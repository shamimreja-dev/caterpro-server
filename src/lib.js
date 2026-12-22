import { getDb } from "./db.js";

export const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export const col = async (name) => (await getDb()).collection(name);
export const httpError = (status, message) => Object.assign(new Error(message), { status });
export const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const ROLES = ["customer", "manager", "admin"];
export const publicFilter = { visibility: "published", archived: { $ne: true }, suspended: { $ne: true } };

export function paging(q, def = 10) {
  const page = Math.max(1, parseInt(q.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(q.limit) || def));
  return { page, limit, skip: (page - 1) * limit };
}

export async function notify(userId, title, message, link = "") {
  const c = await col("notifications");
  await c.insertOne({ userId: String(userId), title, message, link, read: false, createdAt: new Date() });
}

export function errorHandler(err, req, res, _next) {
  if (err?.name === "ZodError") {
    const i = err.issues?.[0];
    return res.status(400).json({ message: `${i?.path?.join(".") || "Input"}: ${i?.message || "is invalid"}` });
  }
  const status = err.status || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ message: status >= 500 ? "Internal server error" : err.message });
}