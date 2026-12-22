import { Router } from "express";
import { z } from "zod";
import { wrap, col, httpError, notify } from "../lib.js";
import { oid } from "../db.js";
import { requireAuth, requireRole } from "../middleware.js";

const r = Router();
const NEXT = { confirmed: "preparation", preparation: "in_progress", in_progress: "completed" };

const bookingSchema = z.object({
  packageId: z.string(),
  eventType: z.string().trim().min(2).max(60),
  eventDate: z.string(),
  location: z.string().trim().min(5).max(250),
  guests: z.coerce.number().int().min(1).max(100000),
  contactPhone: z.string().trim().min(6).max(20),
  specialRequests: z.string().trim().max(1000).optional().default(""),
});

// Customer creates a booking. Price & total are ALWAYS computed from the database.
r.post("/bookings", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const d = bookingSchema.parse(req.body);
  const date = new Date(d.eventDate);
  const tomorrow = new Date(); tomorrow.setHours(0, 0, 0, 0); tomorrow.setDate(tomorrow.getDate() + 1);
  if (isNaN(date) || date < tomorrow) throw httpError(400, "Event date must be tomorrow or later");
  const pkg = await (await col("packages")).findOne({ _id: oid(d.packageId), visibility: "published", archived: { $ne: true }, suspended: { $ne: true } });
  if (!pkg) throw httpError(404, "Package is not available");
  if (d.guests < pkg.minGuests) throw httpError(400, `This package requires at least ${pkg.minGuests} guests`);
  const totalAmount = Math.round(pkg.pricePerPerson * d.guests * 100) / 100;
  const now = new Date();
  const doc = {
    customerId: req.user.id, customerName: req.user.name, customerEmail: req.user.email, contactPhone: d.contactPhone,
    packageId: String(pkg._id), managerId: pkg.managerId,
    packageSnapshot: { name: pkg.name, image: pkg.image, category: pkg.category, shortDescription: pkg.shortDescription, pricePerPerson: pkg.pricePerPerson, menu: pkg.menu },
    eventType: d.eventType, eventDate: date, location: d.location, guests: d.guests, specialRequests: d.specialRequests,
    pricePerPerson: pkg.pricePerPerson, totalAmount,
    status: "pending", paymentStatus: "unpaid", reviewed: false, flagged: false, reported: false,
    history: [{ status: "pending", at: now }], createdAt: now,
  };
  const { insertedId } = await (await col("bookings")).insertOne(doc);
  await notify(pkg.managerId, "New booking request", `${req.user.name} requested ${pkg.name} for ${d.guests} guests.`, "/dashboard/manager/bookings");
  res.status(201).json({ _id: insertedId, totalAmount });
}));

r.get("/bookings/mine", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const q = { customerId: req.user.id };
  if (req.query.status) q.status = req.query.status;
  res.json(await (await col("bookings")).find(q).sort({ createdAt: -1 }).toArray());
}));

r.get("/bookings/:id", requireAuth, wrap(async (req, res) => {
  const b = await (await col("bookings")).findOne({ _id: oid(req.params.id) });
  const u = req.user;
  if (!b || !(u.role === "admin" || b.customerId === u.id || b.managerId === u.id)) throw httpError(404, "Booking not found");
  res.json(b);
}));

r.patch("/bookings/:id/cancel", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const c = await col("bookings");
  const upd = await c.updateOne(
    { _id: oid(req.params.id), customerId: req.user.id, status: "pending" },
    { $set: { status: "cancelled" }, $push: { history: { status: "cancelled", at: new Date() } } }
  );
  if (!upd.modifiedCount) throw httpError(400, "Only your pending requests can be cancelled");
  res.json({ message: "Booking cancelled" });
}));

r.post("/bookings/:id/report", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const note = z.string().trim().min(10).max(800).parse(req.body.note);
  const upd = await (await col("bookings")).updateOne({ _id: oid(req.params.id), customerId: req.user.id }, { $set: { reported: true, issueNote: note } });
  if (!upd.matchedCount) throw httpError(404, "Booking not found");
  res.json({ message: "Issue reported to admin" });
}));

r.post("/reviews", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const d = z.object({ bookingId: z.string(), rating: z.coerce.number().int().min(1).max(5), comment: z.string().trim().min(5).max(600) }).parse(req.body);
  const bc = await col("bookings");
  const b = await bc.findOne({ _id: oid(d.bookingId), customerId: req.user.id });
  if (!b) throw httpError(404, "Booking not found");
  if (b.status !== "completed") throw httpError(400, "You can review only completed events");
  if (b.reviewed) throw httpError(409, "You already reviewed this booking");
  await (await col("reviews")).insertOne({
    bookingId: String(b._id), packageId: b.packageId, packageName: b.packageSnapshot.name, managerId: b.managerId,
    customerId: req.user.id, customerName: req.user.name, customerImage: req.user.image || "", rating: d.rating, comment: d.comment, createdAt: new Date(),
  });
  await bc.updateOne({ _id: b._id }, { $set: { reviewed: true } });
  res.status(201).json({ message: "Thanks for your review" });
}));

// ---------- manager side ----------
const mgr = [requireAuth, requireRole("manager")];

r.get("/manager/bookings", ...mgr, wrap(async (req, res) => {
  const q = { managerId: req.user.id };
  if (req.query.status) q.status = req.query.status;
  res.json(await (await col("bookings")).find(q).sort({ createdAt: -1 }).toArray());
}));

r.get("/manager/events", ...mgr, wrap(async (req, res) => {
  const q = { managerId: req.user.id, status: { $in: ["confirmed", "preparation", "in_progress", "completed"] } };
  res.json(await (await col("bookings")).find(q).sort({ eventDate: 1 }).toArray());
}));

r.patch("/manager/bookings/:id/decision", ...mgr, wrap(async (req, res) => {
  const decision = z.enum(["accept", "reject"]).parse(req.body.decision);
  const status = decision === "accept" ? "confirmed" : "rejected";
  const c = await col("bookings");
  const b = await c.findOneAndUpdate(
    { _id: oid(req.params.id), managerId: req.user.id, status: "pending" },
    { $set: { status }, $push: { history: { status, at: new Date() } } },
    { returnDocument: "after" }
  );
  if (!b) throw httpError(400, "Only your pending requests can be accepted or rejected");
  await notify(b.customerId, `Booking ${status}`, `Your request for ${b.packageSnapshot.name} was ${status}.`, `/dashboard/customer/bookings/${b._id}`);
  res.json({ message: `Booking ${status}` });
}));

r.patch("/manager/bookings/:id/progress", ...mgr, wrap(async (req, res) => {
  const c = await col("bookings");
  const b = await c.findOne({ _id: oid(req.params.id), managerId: req.user.id });
  if (!b) throw httpError(404, "Booking not found");
  const next = NEXT[b.status];
  if (!next) throw httpError(400, "This booking cannot be moved forward");
  const set = { status: next };
  if (next === "completed") { set.completedAt = new Date(); set.paymentStatus = b.paymentStatus === "paid" ? "paid" : "unpaid"; }
  await c.updateOne({ _id: b._id }, { $set: set, $push: { history: { status: next, at: new Date() } } });
  const msg = next === "completed" ? "Your event is completed. You can now pay the full amount from your dashboard." : `Your event is now in ${next.replace("_", " ")}.`;
  await notify(b.customerId, "Event update", msg, `/dashboard/customer/bookings/${b._id}`);
  res.json({ message: `Marked as ${next}`, status: next });
}));

export default r;