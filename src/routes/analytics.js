import { Router } from "express";
import { wrap, col } from "../lib.js";
import { requireAuth, requireRole } from "../middleware.js";

const r = Router();

async function bookingAnalytics(match) {
  const B = await col("bookings");
  const sumStage = { $group: { _id: null, amount: { $sum: "$totalAmount" }, count: { $sum: 1 } } };
  const [facet, monthly, popular] = await Promise.all([
    B.aggregate([{ $match: match }, { $facet: {
      byStatus: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
      revenue: [{ $match: { paymentStatus: "paid" } }, sumStage],
      awaiting: [{ $match: { status: "completed", paymentStatus: { $ne: "paid" } } }, sumStage],
    } }]).toArray(),
    B.aggregate([{ $match: { ...match, paymentStatus: "paid" } },
      { $group: { _id: { $dateToString: { format: "%Y-%m", date: "$paidAt" } }, revenue: { $sum: "$totalAmount" }, bookings: { $sum: 1 } } },
      { $sort: { _id: 1 } }]).toArray(),
    B.aggregate([{ $match: { ...match, status: { $nin: ["rejected", "cancelled"] } } },
      { $group: { _id: "$packageId", name: { $first: "$packageSnapshot.name" }, bookings: { $sum: 1 }, guests: { $sum: "$guests" } } },
      { $sort: { bookings: -1 } }, { $limit: 5 }]).toArray(),
  ]);
  const f = facet[0] || { byStatus: [], revenue: [], awaiting: [] };
  const sc = Object.fromEntries(f.byStatus.map((s) => [s._id, s.count]));
  return {
    total: f.byStatus.reduce((s, x) => s + x.count, 0),
    pending: sc.pending || 0,
    confirmed: (sc.confirmed || 0) + (sc.preparation || 0) + (sc.in_progress || 0),
    completed: sc.completed || 0,
    revenue: f.revenue[0]?.amount || 0, successful: f.revenue[0]?.count || 0,
    awaitingCount: f.awaiting[0]?.count || 0, awaitingAmount: f.awaiting[0]?.amount || 0,
    statusDistribution: f.byStatus.map((s) => ({ name: s._id, value: s.count })),
    monthlyRevenue: monthly.slice(-12).map((m) => ({ month: m._id, revenue: m.revenue, bookings: m.bookings })),
    popular: popular.map((p) => ({ id: p._id, name: p.name, bookings: p.bookings, guests: p.guests })),
  };
}

r.get("/customer", requireAuth, requireRole("customer"), wrap(async (req, res) => {
  const a = await bookingAnalytics({ customerId: req.user.id });
  const recent = await (await col("bookings")).find({ customerId: req.user.id }).sort({ createdAt: -1 }).limit(5).project({ history: 0 }).toArray();
  res.json({ ...a, totalPaid: a.revenue, recent });
}));

r.get("/manager", requireAuth, requireRole("manager"), wrap(async (req, res) => {
  const a = await bookingAnalytics({ managerId: req.user.id });
  const packages = await (await col("packages")).countDocuments({ managerId: req.user.id, archived: { $ne: true } });
  res.json({ ...a, packages });
}));

r.get("/admin", requireAuth, requireRole("admin"), wrap(async (req, res) => {
  const B = await col("bookings");
  const [a, users, packages, perManager, awaiting] = await Promise.all([
    bookingAnalytics({}),
    (await col("user")).aggregate([{ $group: { _id: { $ifNull: ["$role", "customer"] }, count: { $sum: 1 } } }]).toArray(),
    (await col("packages")).countDocuments({ archived: { $ne: true } }),
    B.aggregate([
      { $match: { status: { $nin: ["rejected", "cancelled"] } } },
      { $group: { _id: "$managerId", bookings: { $sum: 1 }, revenue: { $sum: { $cond: [{ $eq: ["$paymentStatus", "paid"] }, "$totalAmount", 0] } } } },
      { $sort: { bookings: -1 } }, { $limit: 8 },
      { $addFields: { mid: { $toObjectId: "$_id" } } },
      { $lookup: { from: "user", localField: "mid", foreignField: "_id", as: "m" } },
      { $project: { bookings: 1, revenue: 1, name: { $ifNull: [{ $arrayElemAt: ["$m.businessName", 0] }, { $arrayElemAt: ["$m.name", 0] }] } } },
    ]).toArray(),
    B.aggregate([{ $match: { status: "completed", paymentStatus: { $ne: "paid" } } }, { $sort: { completedAt: -1 } }, { $limit: 10 },
      { $project: { customerName: 1, totalAmount: 1, completedAt: 1, "packageSnapshot.name": 1 } }]).toArray(),
  ]);
  const roles = Object.fromEntries(users.map((u) => [u._id, u.count]));
  res.json({ ...a, customers: roles.customer || 0, managers: roles.manager || 0, packages, perManager, awaiting });
}));

export default r;