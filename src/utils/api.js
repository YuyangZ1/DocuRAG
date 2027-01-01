import { getSessionId } from "./session";

// `npm start` runs the interface and the server on two ports. A production
// build is served by the server itself, so the same address works.
export const API_URL = process.env.NODE_ENV === "production" ? "" : "http://localhost:5001";

const CODE_KEY = "docurag_access_code";

export const saveAccessCode = (code) => localStorage.setItem(CODE_KEY, code);

export function apiHeaders() {
  const code = localStorage.getItem(CODE_KEY);
  return {
    "X-Session-Id": getSessionId(),
    // Header values must be plain ASCII.
    ...(code && { "X-Access-Code": encodeURIComponent(code) }),
  };
}
