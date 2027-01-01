// limits.js
// Usage limits for a shared, hosted copy. Each one is an environment variable
// (see the Dockerfile) and is off when unset, so local use has no limits.

export const limit = (name) => {
  const value = Number(process.env[name]);
  return value > 0 ? value : Infinity;
};

const counter = { day: "", used: 0 };

// Counts one question against DAILY_QUESTIONS. False when today's are used up.
export function takeQuestion(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  if (counter.day !== day) Object.assign(counter, { day, used: 0 });
  if (counter.used >= limit("DAILY_QUESTIONS")) return false;
  counter.used += 1;
  return true;
}
