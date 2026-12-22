import { Router } from "express";
import { z } from "zod";
import { randomUUID } from "crypto";
import { wrap, col, httpError } from "../lib.js";
import { oid } from "../db.js";
import { requireAuth, requireRole } from "../middleware.js";

const r = Router();
const mgr = [requireAuth, requireRole("manager")];
const url = z.string().trim().url();

export const menuItemSchema = z.object({
  name: z.string().trim().min(2).max(80),
  image: url.or(z.literal("")).optional().default(""),
  description: z.string().trim().max(300).optional().default(""),
  category: z.enum(["Appetizer", "Main Course", "Side Dish", "Salad", "Dessert", "Beverage"]),
});
export const packageSchema = z.object({
  name: z.string().trim().min(3).max(100),
  shortDescription: z.string().trim().min(10).max(160),
  description: z.string().trim().min(20).max(3000),
  category: z.string().trim().min(2),
  image: url,
  pricePerPerson: z.coerce.number().positive().max(1000000),
  minGuests: z.coerce.number().int().min(1).max(100000),
  menu: z.array(menuItemSchema).min(1, "Add at least one menu item"),
  additionalInfo: z.string().trim().max(1000).optional().default(""),
  visibility: z.enum(["published", "hidden"]).default("published"),
});
const withIds = (menu) => menu.map((m) => ({ ...m, id: randomUUID() }));

r.get("/manager/packages", ...mgr, wrap(async (req, res) => {
  const c = await col("packages");
  const items = await c.find({ managerId: req.user.id, archived: { $ne: true } }).sort({ createdAt: -1 }).toArray();
  const counts = await (await col("bookings")).aggregate([
    { $match: { managerId: req.user.id } }, { $group: { _id: "$packageId", n: { $sum: 1 } } },
  ]).toArray();
  const map = Object.fromEntries(counts.map((c) => [c._id, c.n]));
  res.json(items.map((p) => ({ ...p, bookingCount: map[String(p._id)] || 0 })));
}));

r.get("/manager/packages/:id", ...mgr, wrap(async (req, res) => {
  const p = await (await col("packages")).findOne({ _id: oid(req.params.id), managerId: req.user.id, archived: { $ne: true } });
  if (!p) throw httpError(404, "Package not found");
  res.json(p);
}));

r.post("/manager/packages", ...mgr, wrap(async (req, res) => {
  const d = packageSchema.parse(req.body);
  const now = new Date();
  const doc = { ...d, menu: withIds(d.menu), managerId: req.user.id, managerName: req.user.name, featured: false, createdAt: now, updatedAt: now };
  const { insertedId } = await (await col("packages")).insertOne(doc);
  res.status(201).json({ _id: insertedId });
}));

r.put("/manager/packages/:id", ...mgr, wrap(async (req, res) => {
  const d = packageSchema.parse(req.body);
  const upd = await (await col("packages")).updateOne(
    { _id: oid(req.params.id), managerId: req.user.id, archived: { $ne: true } },
    { $set: { ...d, menu: withIds(d.menu), updatedAt: new Date() } }
  );
  if (!upd.matchedCount) throw httpError(404, "Package not found");
  res.json({ message: "Package updated" });
}));

// Packages that have bookings are archived (hidden) so historical bookings stay intact.
export async function removePackage(filter) {
  const c = await col("packages");
  const p = await c.findOne(filter);
  if (!p) throw httpError(404, "Package not found");
  const used = await (await col("bookings")).countDocuments({ packageId: String(p._id) });
  if (used) { await c.updateOne({ _id: p._id }, { $set: { archived: true, visibility: "hidden" } }); return { archived: true }; }
  await c.deleteOne({ _id: p._id });
  return { archived: false };
}

r.delete("/manager/packages/:id", ...mgr, wrap(async (req, res) => {
  res.json(await removePackage({ _id: oid(req.params.id), managerId: req.user.id, archived: { $ne: true } }));
}));

export default r;