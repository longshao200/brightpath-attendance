// Google Meet code saved on a Weekly Slot. The Main Admin may paste the code
// ("abc-defg-hij") or the whole link ("https://meet.google.com/abc-defg-hij");
// only the lowercase code is stored. Empty means no code is saved yet.
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/;

export function normalizeGoogleMeetCode(value) {
  let input = String(value ?? "").trim();
  if (!input) return null;
  if (/^(https?:\/\/)?meet\.google\.com\//i.test(input)) {
    try {
      const url = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
      if (url.hostname.toLowerCase() !== "meet.google.com" || url.username || url.password) throw new Error();
      input = url.pathname.replace(/^\/+|\/+$/g, "");
    } catch {
      throw new Error("Enter a valid Google Meet code or link.");
    }
  }
  const code = input.toLowerCase();
  if (!MEET_CODE.test(code)) throw new Error("Enter a valid Google Meet code or link, for example abc-defg-hij.");
  return code;
}

export function googleMeetUrl(code) {
  const value = String(code ?? "");
  return MEET_CODE.test(value) ? `https://meet.google.com/${value}` : null;
}
