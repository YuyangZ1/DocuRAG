// sessions.js
// Each browser's current document index, in memory. Keyed by the X-Session-Id
// header the frontend generates once per browser (see src/utils/session.js).
// A hosted copy drops documents that are idle or beyond MAX_SESSIONS.

import { limit } from "./limits.js";

const sessions = new Map(); // id -> { index, usedAt }, least recently used first

function prune(now) {
  const idleMs = limit("SESSION_IDLE_MINUTES") * 60 * 1000;
  for (const [id, { usedAt }] of sessions) {
    if (now - usedAt > idleMs || sessions.size > limit("MAX_SESSIONS")) sessions.delete(id);
  }
}

export function saveIndex(id, index, now = Date.now()) {
  sessions.delete(id);
  sessions.set(id, { index, usedAt: now });
  prune(now);
}

export function getIndex(id, now = Date.now()) {
  prune(now);
  const session = sessions.get(id);
  if (!session) return undefined;
  saveIndex(id, session.index, now);
  return session.index;
}
