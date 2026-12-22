// Usage: npm run make-role -- user@email.com admin|manager|customer
import "dotenv/config";
import { getDb } from "../src/db.js";
const [email, role] = process.argv.slice(2);
if (!email || !["admin", "manager", "customer"].includes(role)) { console.log("Usage: npm run make-role -- <email> <admin|manager|customer>"); process.exit(1); }
const db = await getDb();
const r = await db.collection("user").updateOne({ email: email.toLowerCase() }, { $set: { role, status: "active" } });
console.log(r.matchedCount ? `✔ ${email} is now ${role}` : "✖ No user with that email. Register first.");
process.exit(0);