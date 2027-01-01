// limits.js
// Usage limits for a shared, hosted copy. Each one is an environment variable
// (see the Dockerfile) and is off when unset, so local use has no limits.

export const limit = (name) => {
  const value = Number(process.env[name]);
  return value > 0 ? value : Infinity;
};

const MESSAGES = {
  visitor: "You have reached today's demo limit. Please come back tomorrow.",
  all: "Today's demo limit has been reached. Please come back tomorrow.",
};

let today = "";
const used = new Map();

// Counts one use of `kind` ("QUESTIONS" or "UPLOADS") against the daily limits
// DAILY_<kind>_PER_VISITOR and DAILY_<kind>. Returns a message for the visitor
// when a limit is reached, otherwise null.
export function countUse(kind, visitor, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (day !== today) {
    today = day;
    used.clear();
  }

  const visitorKey = `${kind} ${visitor}`;
  const byVisitor = used.get(visitorKey) ?? 0;
  const byAll = used.get(kind) ?? 0;
  if (byVisitor >= limit(`DAILY_${kind}_PER_VISITOR`)) return MESSAGES.visitor;
  if (byAll >= limit(`DAILY_${kind}`)) return MESSAGES.all;

  used.set(visitorKey, byVisitor + 1);
  used.set(kind, byAll + 1);
  return null;
}
