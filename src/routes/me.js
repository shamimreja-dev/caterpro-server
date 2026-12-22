import { Router } from "express";
import { z } from "zod";
import { wrap, col } from "../lib.js";
import { oid } from "../db.js";
import { requireAuth } from "../middleware.js";

const r = Router();

r.get("/me", requireAuth, wrap(async (req, res) => {
  const u = await (await col("user")).findOne({ _id: oid(req.user.id) });
  res.json({ id: String(u._id), name: u.name, email: u.email, image: u.image || "", role: u.role || "customer", status: u.status || "active",
    phone: u.phone || "", address: u.address || "", businessName: u.businessName || "", businessDescription: u.businessDescription || "", businessImage: u.businessImage || "" });
}));

const url = z.string().trim().url().or(z.literal("")).optional();
const profileSchema = z.object({
  name: z.string().trim().min(2).max(80),
  image: url,
  phone: z.string().trim().max(20).optional(),
  address: z.string().trim().max(200).optional(),
  businessName: z.string().trim().max(100).optional(),
  businessDescription: z.string().trim().max(600).optional(),
  businessImage: url,
});

r.patch("/me", requireAuth, wrap(async (req, res) => {
  const data = profileSchema.parse(req.body);
  if (req.user.role !== "manager") {
    delete data.businessName; delete data.businessDescription; delete data.businessImage;
  }
  await (await col("user")).updateOne({ _id: oid(req.user.id) }, { $set: { ...data, updatedAt: new Date() } });
  res.json({ message: "Profile updated" });
}));

r.get("/notifications", requireAuth, wrap(async (req, res) => {
  const c = await col("notifications");
  const items = await c.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(20).toArray();
  res.json({ items, unread: items.filter((n) => !n.read).length });
}));

r.patch("/notifications/read-all", requireAuth, wrap(async (req, res) => {
  await (await col("notifications")).updateMany({ userId: req.user.id, read: false }, { $set: { read: true } });
  res.json({ ok: true });
}));

export default r;