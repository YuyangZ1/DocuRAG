// access.js
// Optional access code, for a hosted copy that should stay private. With
// ACCESS_CODE unset, every request is allowed.

import crypto from "crypto";

const MAX_WRONG_CODES = 20;
const WINDOW_MS = 15 * 60 * 1000;
const wrongCodes = new Map(); // ip -> { count, since }

const hash = (text) => crypto.createHash("sha256").update(text).digest();
const sameText = (a, b) => crypto.timingSafeEqual(hash(a), hash(b));

export function requireAccess(req, res, next) {
  const expected = process.env.ACCESS_CODE;
  if (!expected) return next();

  const now = Date.now();
  for (const [ip, entry] of wrongCodes) {
    if (now - entry.since > WINDOW_MS) wrongCodes.delete(ip);
  }
  const entry = wrongCodes.get(req.ip) ?? { count: 0, since: now };
  if (entry.count >= MAX_WRONG_CODES) {
    return res.status(429).send({ error: "Too many attempts. Please try again in 15 minutes." });
  }

  // The interface URL-encodes the code, because headers must be plain ASCII.
  const given = req.get("X-Access-Code");
  if (given && sameText(given, encodeURIComponent(expected))) return next();

  // Opening the page sends no code yet, so only a wrong code counts.
  if (given) wrongCodes.set(req.ip, { ...entry, count: entry.count + 1 });
  res.status(401).send({
    error: given ? "That access code is not correct." : "Please enter the access code.",
  });
}
