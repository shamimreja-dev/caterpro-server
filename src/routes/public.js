import { Router } from "express";
import { z } from "zod";
import { wrap, col, esc, paging, publicFilter, httpError } from "../lib.js";
import { oid } from "../db.js";

const r = Router();

r.get("/categories", wrap(async (req, res) => {
  res.json(await (await col("categories")).find().sort({ name: 1 }).toArray());
}));

r.get("/packages/featured", wrap(async (req, res) => {
  const items = await (await col("packages")).find(publicFilter).sort({ featured: -1, createdAt: -1 }).limit(6).toArray();
  res.json(items);
}));

// Challenge 1: search + category + price range + sort + pagination, all in MongoDB
r.get("/packages", wrap(async (req, res) => {
  const { search = "", category = "", minPrice, maxPrice, sort = "" } = req.query;
  const { page, limit, skip } = paging(req.query, 9);
  const q = { ...publicFilter };
  if (search.trim()) q.name = { $regex: esc(search.trim()), $options: "i" };
  if (category) q.category = category;
  const price = {};
  if (minPrice !== undefined && minPrice !== "" && !isNaN(minPrice)) price.$gte = Number(minPrice);
  if (maxPrice !== undefined && maxPrice !== "" && !isNaN(maxPrice)) price.$lte = Number(maxPrice);
  if (Object.keys(price).length) q.pricePerPerson = price;
  const order = sort === "price_asc" ? { pricePerPerson: 1 } : sort === "price_desc" ? { pricePerPerson: -1 } : { createdAt: -1 };
  const c = await col("packages");
  const [items, total] = await Promise.all([c.find(q).sort(order).skip(skip).limit(limit).toArray(), c.countDocuments(q)]);
  res.json({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)) });
}));

r.get("/packages/:id", wrap(async (req, res) => {
  const id = oid(req.params.id);
  if (!id) throw httpError(404, "Package not found");
  const pkg = await (await col("packages")).findOne({ _id: id, ...publicFilter });
  if (!pkg) throw httpError(404, "Package not found");
  const manager = await (await col("user")).findOne(
    { _id: oid(pkg.managerId) },
    { projection: { name: 1, image: 1, businessName: 1, businessDescription: 1, businessImage: 1, phone: 1, address: 1 } }
  );
  res.json({ ...pkg, manager });
}));

r.get("/reviews", wrap(async (req, res) => {
  const items = await (await col("reviews")).find().sort({ rating: -1, createdAt: -1 }).limit(6).toArray();
  res.json(items);
}));

r.get("/reviews/package/:id", wrap(async (req, res) => {
  res.json(await (await col("reviews")).find({ packageId: req.params.id }).sort({ createdAt: -1 }).limit(20).toArray());
}));

const contactSchema = z.object({
  name: z.string().trim().min(2),
  email: z.string().trim().email(),
  subject: z.string().trim().min(3).max(120),
  message: z.string().trim().min(10).max(2000),
});
r.post("/contact", wrap(async (req, res) => {
  const data = contactSchema.parse(req.body);
  await (await col("messages")).insertOne({ ...data, createdAt: new Date() });
  res.status(201).json({ message: "Message received" });
}));

export default r;