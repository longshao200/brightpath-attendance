// Google Meet meeting links. Validated on the server; the client check is only a convenience.
const MEET_CODE = /^\/[a-z]{3}-[a-z]{4}-[a-z]{3}$/;
const MAX_LENGTH = 200;

/**
 * Returns the canonical link `https://meet.google.com/abc-defg-hij`, or null when blank.
 * Throws a user-facing Error for anything that is not a Google Meet meeting link:
 * non-https, credentials, another host, a lookalike host, or a path that is not a meeting code.
 * Query strings and fragments are dropped so tracking or auth parameters are never stored.
 */
export function normalizeGoogleMeetUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  const invalid = () => new Error("Enter a valid Google Meet link, for example https://meet.google.com/abc-defg-hij.");
  if (raw.length > MAX_LENGTH) throw invalid();
  let url;
  try { url = new URL(raw); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hostname.toLowerCase() !== "meet.google.com") throw invalid();
  const path = url.pathname.toLowerCase();
  if (!MEET_CODE.test(path)) throw invalid();
  return `https://meet.google.com${path}`;
}

export function requireGoogleMeetUrl(value) {
  const url = normalizeGoogleMeetUrl(value);
  if (!url) throw new Error("A Google Meet link is required when Google Meet is the Platform.");
  return url;
}
