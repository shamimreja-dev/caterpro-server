import { Router } from "express";
import { z } from "zod";
import { wrap, col, httpError, esc, paging, ROLES, notify } from "../lib.js";
import { oid } from "../db.js";
import { requireAuth, requireRole } from "../middleware.js";
import { removePackage } from "./manager.js";
import Stripe from "stripe";

const r = Router();
r.use("/admin", requireAuth, requireRole("admin"));
const pageOut = (items, total, page, limit) => ({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
const userProj = { projection: { name: 1, email: 1, image: 1, role: 1, status: 1, phone: 1, address: 1, businessName: 1, businessDescription: 1, createdAt: 1 } };

// ----- managers -----
r.get("/admin/managers", wrap(async (req, res) => {
  const users = await (await col("user")).find({ role: "manager" }, userProj).sort({ createdAt: -1 }).toArray();
  const [pk, bk] = await Promise.all([
    (await col("packages")).aggregate([{ $match: { archived: { $ne: true } } }, { $group: { _id: "$managerId", n: { $sum: 1 } } }]).toArray(),
    (await col("bookings")).aggregate([{ $group: { _id: "$managerId", n: { $sum: 1 } } }]).toArray(),
  ]);
  const pm = Object.fromEntries(pk.map((x) => [x._id, x.n])), bm = Object.fromEntries(bk.map((x) => [x._id, x.n]));
  res.json(users.map((u) => ({ ...u, packages: pm[String(u._id)] || 0, bookings: bm[String(u._id)] || 0 })));
}));

r.get("/admin/managers/:id", wrap(async (req, res) => {
  const id = req.params.id;
  const user = await (await col("user")).findOne({ _id: oid(id), role: "manager" }, userProj);
  if (!user) throw httpError(404, "Manager not found");
  const [packages, bookings] = await Promise.all([
    (await col("packages")).find({ managerId: id, archived: { $ne: true } }).project({ menu: 0, description: 0 }).toArray(),
    (await col("bookings")).find({ managerId: id }).sort({ createdAt: -1 }).limit(20).project({ packageSnapshot: 0, history: 0 }).toArray(),
  ]);
  res.json({ user, packages, bookings });
}));

r.post("/admin/managers", wrap(async (req, res) => {
  const email = z.string().trim().email().parse(req.body.email).toLowerCase();
  const c = await col("user");
  const u = await c.findOne({ email });
  if (!u) throw httpError(404, "No registered user with this email. Ask them to register first.");
  if (u.role === "admin") throw httpError(400, "This user is an admin");
  await c.updateOne({ _id: u._id }, { $set: { role: "manager", status: "active" } });
  await notify(u._id, "You are now a Catering Manager", "Your account was authorised. Log in again to see your manager dashboard.");
  res.json({ message: `${u.name} is now a catering manager` });
}));

r.patch("/admin/users/:id/status", wrap(async (req, res) => {
  const status = z.enum(["active", "inactive"]).parse(req.body.status);
  const id = oid(req.params.id);
  if (String(id) === req.user.id) throw httpError(400, "You cannot deactivate yourself");
  const upd = await (await col("user")).updateOne({ _id: id }, { $set: { status } });
  if (!upd.matchedCount) throw httpError(404, "User not found");
  await (await col("packages")).updateMany({ managerId: String(id) }, { $set: { suspended: status === "inactive" } });
  res.json({ message: `Account ${status === "active" ? "activated" : "deactivated"}` });
}));

r.patch("/admin/users/:id/role", wrap(async (req, res) => {
  const role = z.enum(ROLES).parse(req.body.role);
  if (req.params.id === req.user.id) throw httpError(400, "You cannot change your own role");
  const upd = await (await col("user")).updateOne({ _id: oid(req.params.id) }, { $set: { role } });
  if (!upd.matchedCount) throw httpError(404, "User not found");
  res.json({ message: `Role changed to ${role}` });
}));

// ----- customers / users -----
r.get("/admin/customers", wrap(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 10);
  const q = {};
  q.role = req.query.role && ROLES.includes(req.query.role) ? req.query.role : "customer";
  if (req.query.search?.trim()) { const s = { $regex: esc(req.query.search.trim()), $options: "i" }; q.$or = [{ name: s }, { email: s }]; }
  const c = await col("user");
  const [items, total] = await Promise.all([c.find(q, userProj).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(), c.countDocuments(q)]);
  res.json(pageOut(items, total, page, limit));
}));

r.get("/admin/customers/:id", wrap(async (req, res) => {
  const user = await (await col("user")).findOne({ _id: oid(req.params.id) }, userProj);
  if (!user) throw httpError(404, "User not found");
  const bookings = await (await col("bookings")).find({ customerId: req.params.id }).sort({ createdAt: -1 }).limit(10).project({ packageSnapshot: 0, history: 0 }).toArray();
  res.json({ user, bookings });
}));

// ----- packages -----
r.get("/admin/packages", wrap(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 10);
  const q = { archived: { $ne: true } };
  if (req.query.search?.trim()) q.name = { $regex: esc(req.query.search.trim()), $options: "i" };
  if (req.query.category) q.category = req.query.category;
  if (req.query.visibility) q.visibility = req.query.visibility;
  const c = await col("packages");
  const [items, total] = await Promise.all([c.find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(), c.countDocuments(q)]);
  res.json(pageOut(items, total, page, limit));
}));

r.get("/admin/packages/:id", wrap(async (req, res) => {
  const p = await (await col("packages")).findOne({ _id: oid(req.params.id) });
  if (!p) throw httpError(404, "Package not found");
  res.json(p);
}));

r.patch("/admin/packages/:id", wrap(async (req, res) => {
  const d = z.object({
    name: z.string().trim().min(3).max(100).optional(),
    shortDescription: z.string().trim().min(10).max(160).optional(),
    visibility: z.enum(["published", "hidden"]).optional(),
    featured: z.boolean().optional(),
  }).parse(req.body);
  const upd = await (await col("packages")).updateOne({ _id: oid(req.params.id) }, { $set: { ...d, updatedAt: new Date() } });
  if (!upd.matchedCount) throw httpError(404, "Package not found");
  res.json({ message: "Package updated" });
}));

r.delete("/admin/packages/:id", wrap(async (req, res) => {
  res.json(await removePackage({ _id: oid(req.params.id) }));
}));

// ----- categories -----
const catSchema = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().min(5).max(300), image: z.string().trim().url() });
r.post("/admin/categories", wrap(async (req, res) => {
  const d = catSchema.parse(req.body);
  const c = await col("categories");
  if (await c.findOne({ name: d.name })) throw httpError(409, "Category already exists");
  await c.insertOne({ ...d, createdAt: new Date() });
  res.status(201).json({ message: "Category created" });
}));
r.put("/admin/categories/:id", wrap(async (req, res) => {
  const d = catSchema.parse(req.body);
  const c = await col("categories");
  const old = await c.findOne({ _id: oid(req.params.id) });
  if (!old) throw httpError(404, "Category not found");
  await c.updateOne({ _id: old._id }, { $set: d });
  if (old.name !== d.name) await (await col("packages")).updateMany({ category: old.name }, { $set: { category: d.name } });
  res.json({ message: "Category updated" });
}));
r.delete("/admin/categories/:id", wrap(async (req, res) => {
  const c = await col("categories");
  const old = await c.findOne({ _id: oid(req.params.id) });
  if (!old) throw httpError(404, "Category not found");
  if (await (await col("packages")).countDocuments({ category: old.name, archived: { $ne: true } })) throw httpError(400, "Category is used by existing packages");
  await c.deleteOne({ _id: old._id });
  res.json({ message: "Category deleted" });
}));

// ----- bookings -----
r.get("/admin/bookings", wrap(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 10);
  const { search, managerId, status, paymentStatus, from, to, flagged } = req.query;
  const q = {};
  if (search?.trim()) q.customerName = { $regex: esc(search.trim()), $options: "i" };
  if (managerId) q.managerId = managerId;
  if (status) q.status = status;
  if (paymentStatus === "awaiting") { q.status = "completed"; q.paymentStatus = { $ne: "paid" }; }
  else if (paymentStatus) q.paymentStatus = paymentStatus;
  if (from || to) { q.eventDate = {}; if (from) q.eventDate.$gte = new Date(from); if (to) q.eventDate.$lte = new Date(to + "T23:59:59"); }
  if (flagged === "true") q.$or = [{ flagged: true }, { reported: true }];
  const c = await col("bookings");
  const [items, total] = await Promise.all([c.find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(), c.countDocuments(q)]);
  res.json(pageOut(items, total, page, limit));
}));

r.patch("/admin/bookings/:id/flag", wrap(async (req, res) => {
  const d = z.object({ flagged: z.boolean(), issueNote: z.string().trim().max(800).optional(), cancel: z.boolean().optional() }).parse(req.body);
  const c = await col("bookings");
  const b = await c.findOne({ _id: oid(req.params.id) });
  if (!b) throw httpError(404, "Booking not found");
  const set = { flagged: d.flagged, ...(d.issueNote !== undefined ? { issueNote: d.issueNote } : {}), reported: d.flagged ? b.reported : false };
  const update = { $set: set };
  if (d.cancel && ["pending", "confirmed"].includes(b.status)) {
    set.status = "cancelled"; update.$push = { history: { status: "cancelled", at: new Date() } };
    await notify(b.customerId, "Booking cancelled by admin", "A booking was cancelled after a platform review.");
    await notify(b.managerId, "Booking cancelled by admin", "A booking was cancelled after a platform review.");
  }
  await c.updateOne({ _id: b._id }, update);
  res.json({ message: "Booking updated" });
}));

// ----- transactions -----
r.get("/admin/transactions", wrap(async (req, res) => {
  const { page, limit, skip } = paging(req.query, 10);
  const q = req.query.status ? { status: req.query.status } : {};
  const c = await col("transactions");
  const [items, total, sum] = await Promise.all([
    c.find(q).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(), c.countDocuments(q),
    c.aggregate([{ $group: { _id: "$status", count: { $sum: 1 }, amount: { $sum: "$amount" } } }]).toArray(),
  ]);
  const mgrIds = [...new Set(items.map((t) => t.managerId))].map(oid).filter(Boolean);
  const mgrs = await (await col("user")).find({ _id: { $in: mgrIds } }).project({ name: 1, businessName: 1 }).toArray();
  const mm = Object.fromEntries(mgrs.map((m) => [String(m._id), m.businessName || m.name]));
  res.json({ ...pageOut(items.map((t) => ({ ...t, managerName: mm[t.managerId] || "—" })), total, page, limit), summary: Object.fromEntries(sum.map((s) => [s._id, { count: s.count, amount: s.amount }])) });
}));

r.patch("/admin/transactions/:id/refund", wrap(async (req, res) => {
  const c = await col("transactions");
  const t = await c.findOne({ _id: oid(req.params.id) });
  if (!t || t.status !== "paid") throw httpError(400, "Only paid transactions can be refunded");
  if (t.paymentIntent && process.env.STRIPE_SECRET_KEY) {
    try { await new Stripe(process.env.STRIPE_SECRET_KEY).refunds.create({ payment_intent: t.paymentIntent }); }
    catch (e) { throw httpError(502, `Stripe refund failed: ${e.message}`); }
  }
  await c.updateOne({ _id: t._id }, { $set: { status: "refunded", refundedAt: new Date() } });
  await (await col("bookings")).updateOne({ _id: oid(t.bookingId) }, { $set: { paymentStatus: "refunded" } });
  await notify(t.customerId, "Payment refunded", `Your payment ${t.tranId} was refunded.`);
  res.json({ message: "Transaction refunded" });
}));

export default r;