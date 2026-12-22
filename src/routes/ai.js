import { Router } from "express";
import { wrap, col, publicFilter, httpError } from "../lib.js";

const r = Router();
const hits = new Map(); // tiny in-memory rate limit: 20 requests / minute / IP
function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now); hits.set(ip, arr);
  return arr.length > 20;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function generateWithRetry(modelName, payload, apiKey, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(payload),
      }
    );
    if (resp.ok) return resp;

    const text = await resp.text();
    console.error("Gemini error", modelName, resp.status, text);

    const retryable = resp.status === 503 || resp.status === 429;
    if (!retryable || attempt === retries) {
      return { ok: false, status: resp.status };
    }
    await sleep(500 * (attempt + 1));
  }
}

r.post("/chat", wrap(async (req, res) => {
  if (limited(req.ip)) throw httpError(429, "Too many messages. Please wait a minute.");
  if (!process.env.GEMINI_API_KEY) throw httpError(503, "AI assistant is not configured");
  const raw = Array.isArray(req.body.messages) ? req.body.messages.slice(-10) : [];
  const contents = raw.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: String(m.content || "").slice(0, 1000) }] }));
  if (!contents.length || contents[contents.length - 1].role !== "user") throw httpError(400, "Send a user message");

  const pkgs = await (await col("packages")).find(publicFilter).project({ name: 1, category: 1, pricePerPerson: 1, minGuests: 1, shortDescription: 1, menu: 1 }).limit(60).toArray();
  const catalog = pkgs.length
    ? pkgs.map((p) => `- ID ${p._id} | ${p.name} | ${p.category} | ${p.pricePerPerson} BDT per person | min ${p.minGuests} guests | ${p.shortDescription} | Menu: ${p.menu.map((m) => `${m.name} (${m.category})`).join(", ")}`).join("\n")
    : "No packages are published right now.";

  const system = `You are "CaterPro Assistant", the helper of CaterPro, a catering booking platform in Bangladesh.
Rules:
- Recommend ONLY packages from the CATALOG below. Never invent packages, prices, menu items or availability. If nothing fits, say so and suggest the closest option.
- Total cost = price per person x guests. Do the arithmetic carefully and mention if guests are below the package minimum or the total exceeds the budget.
- When you recommend a package, write it as a link like [Package Name](/packages/ID) using its exact ID.
- Platform facts: customers browse packages, submit a booking request (date, location, guests). The manager accepts or rejects it. No payment is needed at booking. After the manager marks the event Completed, the customer pays the full amount online once (card via Stripe). Total is fixed by the package price, with no negotiation, quotation or partial payment. Customers can cancel while a request is pending.
- Keep answers short, friendly and practical (under 150 words). Use plain text; no markdown other than the package links.
- For unrelated topics, politely steer back to catering and the platform.

CATALOG:
${catalog}`;

  const primaryModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const fallbackModel = process.env.GEMINI_FALLBACK_MODEL || "";
  const payload = {
    systemInstruction: { parts: [{ text: system }] },
    contents,
    generationConfig: { temperature: 0.4, maxOutputTokens: 600 },
  };

  let resp = await generateWithRetry(primaryModel, payload, process.env.GEMINI_API_KEY, 2);
  if (!resp.ok && fallbackModel && fallbackModel !== primaryModel) {
    resp = await generateWithRetry(fallbackModel, payload, process.env.GEMINI_API_KEY, 1);
  }
  if (!resp.ok) throw httpError(502, "The AI service is unavailable right now");

  const data = await resp.json();
  const reply = data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") || "Sorry, I could not come up with an answer. Please rephrase your question.";
  res.json({ reply });
}));

export default r;