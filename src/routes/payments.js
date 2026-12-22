import { Router } from "express";
import Stripe from "stripe";
import { randomUUID } from "crypto";
import { wrap, col, httpError, notify } from "../lib.js";
import { oid } from "../db.js";
import { requireAuth, requireRole } from "../middleware.js";

const r = Router();
const stripe = () => {
  if (!process.env.STRIPE_SECRET_KEY) throw httpError(500, "Payment gateway is not configured");
  return new Stripe(process.env.STRIPE_SECRET_KEY);
};
const currency = () => (process.env.STRIPE_CURRENCY || "bdt").toLowerCase();

// 1) Customer starts payment. Amount comes from the DB booking, never from the request.
r.post("/checkout", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const bc = await col("bookings"), tc = await col("transactions");
  const b = await bc.findOne({ _id: oid(req.body.bookingId), customerId: req.user.id });
  if (!b) throw httpError(404, "Booking not found");
  if (b.status !== "completed") throw httpError(400, "Payment is available only after the event is completed");
  if (b.paymentStatus === "paid") throw httpError(409, "This booking is already paid");
  const tranId = `CP-${Date.now()}-${randomUUID().slice(0, 8).toUpperCase()}`;
  const session = await stripe().checkout.sessions.create({
    mode: "payment",
    customer_email: req.user.email,
    line_items: [{ quantity: 1, price_data: { currency: currency(), unit_amount: Math.round(b.totalAmount * 100),
      product_data: { name: `${b.packageSnapshot.name} (${b.guests} guests)` } } }],
    metadata: { bookingId: String(b._id), tranId },
    success_url: `${process.env.CLIENT_URL.split(",")[0].trim()}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${process.env.CLIENT_URL.split(",")[0].trim()}/payment/cancel?booking=${b._id}`,
  });
  await tc.updateMany({ bookingId: String(b._id), status: "pending" }, { $set: { status: "failed", note: "Superseded by a new attempt" } });
  await tc.insertOne({ tranId, bookingId: String(b._id), packageName: b.packageSnapshot.name, customerId: req.user.id, customerName: req.user.name,
    customerEmail: req.user.email, managerId: b.managerId, amount: b.totalAmount, currency: currency().toUpperCase(),
    method: "Card (Stripe)", status: "pending", sessionId: session.id, createdAt: new Date() });
  await bc.updateOne({ _id: b._id }, { $set: { paymentStatus: "pending" } });
  res.json({ url: session.url });
}));

// Server-side verification with Stripe, then an atomic "only once" update.
async function finalize(sessionId, userId) {
  const tc = await col("transactions"), bc = await col("bookings");
  const tx = await tc.findOne({ sessionId });
  if (!tx) throw httpError(404, "Transaction not found");
  if (userId && tx.customerId !== userId) throw httpError(404, "Transaction not found");
  if (tx.status === "paid") return tx;
  const s = await stripe().checkout.sessions.retrieve(sessionId);
  const valid = s.payment_status === "paid" && s.metadata?.bookingId === tx.bookingId && s.amount_total === Math.round(tx.amount * 100);
  if (!valid) { await tc.updateOne({ _id: tx._id }, { $set: { status: "failed" } }); await bc.updateOne({ _id: oid(tx.bookingId), paymentStatus: "pending" }, { $set: { paymentStatus: "unpaid" } }); throw httpError(400, "Payment could not be verified"); }
  const upd = await bc.updateOne({ _id: oid(tx.bookingId), paymentStatus: { $ne: "paid" } }, { $set: { paymentStatus: "paid", paidAt: new Date(), tranId: tx.tranId } });
  if (!upd.modifiedCount) { await tc.updateOne({ _id: tx._id }, { $set: { status: "failed", note: "Booking already paid" } }); throw httpError(409, "This booking is already paid"); }
  await tc.updateOne({ _id: tx._id }, { $set: { status: "paid", paidAt: new Date(), paymentIntent: s.payment_intent } });
  await notify(tx.customerId, "Payment successful", `We received your payment of ${tx.amount} ${tx.currency} (${tx.tranId}).`, `/dashboard/customer/bookings/${tx.bookingId}`);
  await notify(tx.managerId, "Payment received", `${tx.customerName} paid ${tx.amount} ${tx.currency} for ${tx.packageName}.`, "/dashboard/manager/payments");
  return { ...tx, status: "paid" };
}

r.post("/confirm", requireAuth, wrap(async (req, res) => {
  const tx = await finalize(String(req.body.sessionId || ""), req.user.id);
  res.json({ status: "paid", tranId: tx.tranId, bookingId: tx.bookingId, amount: tx.amount, currency: tx.currency });
}));

export async function webhook(req, res) {
  try {
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!secret) return res.status(200).end();
    const event = stripe().webhooks.constructEvent(req.body, req.headers["stripe-signature"], secret);
    if (event.type === "checkout.session.completed") await finalize(event.data.object.id).catch(() => {});
    res.json({ received: true });
  } catch (e) {
    res.status(400).send(`Webhook error: ${e.message}`);
  }
}

r.get("/mine", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  res.json(await (await col("transactions")).find({ customerId: req.user.id }).sort({ createdAt: -1 }).toArray());
}));

r.get("/manager", requireAuth, requireRole("manager"), wrap(async (req, res) => {
  const [items, awaiting] = await Promise.all([
    (await col("transactions")).find({ managerId: req.user.id }).sort({ createdAt: -1 }).toArray(),
    (await col("bookings")).find({ managerId: req.user.id, status: "completed", paymentStatus: { $ne: "paid" } }).project({ history: 0 }).toArray(),
  ]);
  const paid = items.filter((t) => t.status === "paid");
  res.json({ items, awaiting, summary: {
    received: paid.reduce((s, t) => s + t.amount, 0), successful: paid.length,
    pending: awaiting.reduce((s, b) => s + b.totalAmount, 0), awaitingCount: awaiting.length } });
}));

export default r;