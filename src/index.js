import "dotenv/config";
import express from "express";
import cors from "cors";
import { errorHandler } from "./lib.js";
import publicRoutes from "./routes/public.js";
import meRoutes from "./routes/me.js";
import bookingRoutes from "./routes/bookings.js";
import managerRoutes from "./routes/manager.js";
import adminRoutes from "./routes/admin.js";
import paymentRoutes, { webhook } from "./routes/payments.js";
import analyticsRoutes from "./routes/analytics.js";
import aiRoutes from "./routes/ai.js";

const app = express();
app.use(
  cors({
    origin: (process.env.CLIENT_URL || "http://localhost:3000").split(",").map((s) => s.trim()),
    allowedHeaders: ["Content-Type", "Authorization"],
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  })
);
app.post("/api/payments/webhook", express.raw({ type: "application/json" }), webhook);
app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => res.json({ name: "CaterPro API", status: "ok" }));
app.use("/api", publicRoutes);
app.use("/api", meRoutes);
app.use("/api", bookingRoutes);
app.use("/api", managerRoutes);
app.use("/api", adminRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/ai", aiRoutes);

app.use((req, res) => res.status(404).json({ message: "Route not found" }));
app.use(errorHandler);

if (!process.env.VERCEL) {
  const port = process.env.PORT || 5000;
  app.listen(port, () => console.log(`CaterPro API running on http://localhost:${port}`));
}
export default app;