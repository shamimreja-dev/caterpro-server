import { createRemoteJWKSet, jwtVerify } from "jose";
import { getDb, oid } from "./db.js";

let jwks;
const getJwks = () => (jwks ||= createRemoteJWKSet(new URL(`${process.env.AUTH_URL}/api/auth/jwks`)));

export async function requireAuth(req, res, next) {
  try {
    const h = req.headers.authorization || "";
    if (!h.startsWith("Bearer ")) return res.status(401).json({ message: "Authentication required" });
    const { payload } = await jwtVerify(h.slice(7), getJwks(), { issuer: process.env.AUTH_URL });
    const db = await getDb();
    const id = oid(payload.id || payload.sub);
    const user = id && (await db.collection("user").findOne({ _id: id }));
    if (!user) return res.status(401).json({ message: "User not found" });
    if (user.status === "inactive") return res.status(403).json({ message: "Your account has been deactivated" });
    req.user = { id: String(user._id), name: user.name, email: user.email, image: user.image, role: user.role || "customer" };
    next();
  } catch (e) {
    res.status(401).json({ message: "Invalid or expired token" });
  }
}

export const requireRole = (...roles) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : res.status(403).json({ message: "You do not have permission to do this" });