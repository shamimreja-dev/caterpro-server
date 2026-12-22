// Usage: npm run seed                  -> categories only
//        npm run seed -- manager@x.com -> categories + sample packages owned by that manager
import "dotenv/config";
import { getDb } from "../src/db.js";
import { randomUUID } from "crypto";

const img = (id) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=900&q=70`;
const categories = [
  ["Wedding Catering", "Grand multi-course feasts for your big day.", "photo-1519225421980-715cb0215aed"],
  ["Corporate Catering", "Reliable lunch, tea and conference menus.", "photo-1555244162-803834f70033"],
  ["Birthday Catering", "Fun, crowd-pleasing menus for every age.", "photo-1504674900247-0877df9cc836"],
  ["Outdoor Catering", "Grills, live stations and picnic-ready food.", "photo-1555939594-58d7cb561ad1"],
  ["Family Event Catering", "Homestyle comfort food for gatherings.", "photo-1467003909585-2f8a72700288"],
];
const M = (name, category, description = "") => ({ id: randomUUID(), name, category, description, image: "" });
const pk = (name, cat, price, min, imgId, short, items) => ({
  name, category: cat, pricePerPerson: price, minGuests: min, image: img(imgId), shortDescription: short,
  description: `${short} Our team handles cooking, serving, setup and clean-up so you can focus on your guests.`,
  additionalInfo: "Service staff and disposable-free serving ware included. Venue must provide a prep area.",
  menu: items.map(([n, c, d]) => M(n, c, d)), visibility: "published", featured: false,
});
const packages = [
  pk("Royal Wedding Feast", "Wedding Catering", 1200, 150, "photo-1519225421980-715cb0215aed", "Seven-course Bengali wedding spread with live kacchi station.", [["Kacchi Biryani", "Main Course", "Slow-cooked mutton biryani"], ["Chicken Roast", "Main Course", "Rich, mildly sweet roast"], ["Beef Rezala", "Main Course", ""], ["Borhani", "Beverage", "Spiced yogurt drink"], ["Firni", "Dessert", ""], ["Green Salad", "Salad", ""]]),
  pk("Boardroom Lunch Box", "Corporate Catering", 450, 20, "photo-1555244162-803834f70033", "Neatly boxed lunch with rice, curry and a side for meetings.", [["Chicken Curry", "Main Course", ""], ["Steamed Rice", "Side Dish", ""], ["Mixed Vegetables", "Side Dish", ""], ["Mineral Water", "Beverage", ""]]),
  pk("Birthday Party Bash", "Birthday Catering", 480, 30, "photo-1504674900247-0877df9cc836", "Kid-friendly menu with fried chicken, pasta and cupcakes.", [["Fried Chicken", "Main Course", ""], ["Creamy Pasta", "Main Course", ""], ["French Fries", "Side Dish", ""], ["Cupcakes", "Dessert", ""], ["Fruit Punch", "Beverage", ""]]),
  pk("Garden BBQ Night", "Outdoor Catering", 750, 40, "photo-1555939594-58d7cb561ad1", "Charcoal grill with skewers, naan and live service.", [["Chicken Tikka", "Appetizer", ""], ["Beef Seekh Kabab", "Main Course", ""], ["Butter Naan", "Side Dish", ""], ["Coleslaw", "Salad", ""], ["Lemon Mint Cooler", "Beverage", ""]]),
  pk("Family Gathering Platter", "Family Event Catering", 600, 25, "photo-1467003909585-2f8a72700288", "Homestyle polao, roast and vegetables for family get-togethers.", [["Chicken Polao", "Main Course", ""], ["Chicken Roast", "Main Course", ""], ["Mixed Vegetable", "Side Dish", ""], ["Rasmalai", "Dessert", ""]]),
  pk("Executive Tea & Snacks", "Corporate Catering", 280, 15, "photo-1540189549336-e6e99c3679fe", "Light snacks and tea for seminars and workshops.", [["Samosa", "Appetizer", ""], ["Club Sandwich", "Appetizer", ""], ["Fruit Salad", "Salad", ""], ["Tea & Coffee", "Beverage", ""]]),
];

const db = await getDb();
for (const [name, description, id] of categories) {
  await db.collection("categories").updateOne({ name }, { $setOnInsert: { name, description, image: img(id), createdAt: new Date() } }, { upsert: true });
}
console.log("✔ categories ready");
const email = process.argv[2];
if (email) {
  const m = await db.collection("user").findOne({ email: email.toLowerCase() });
  if (!m) { console.log("✖ manager not found — register first"); process.exit(1); }
  await db.collection("user").updateOne({ _id: m._id }, { $set: { role: "manager", status: "active", businessName: m.businessName || "Spice & Table Catering" } });
  for (const p of packages) {
    await db.collection("packages").updateOne({ name: p.name, managerId: String(m._id) }, { $setOnInsert: { ...p, managerId: String(m._id), managerName: m.name, createdAt: new Date(), updatedAt: new Date() } }, { upsert: true });
  }
  console.log(`✔ ${packages.length} sample packages added for ${email}`);
}
process.exit(0);