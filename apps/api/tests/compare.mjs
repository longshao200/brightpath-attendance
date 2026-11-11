// Golden-comparison helpers shared by golden.test.mjs and integration.test.mjs: capture a
// Response and normalize only values that are random by design (UUIDs, tokens, timestamps,
// hostnames, timing fields) so legacy and Shared API responses can be compared exactly.
export const ORIGIN = /https:\/\/(legacy\.invalid|teacher\.portal\.invalid|admin\.portal\.invalid)/g;
export const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
export const HEX64 = /\b[0-9a-f]{64}\b/g;
export const ISO = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?/g;
export const TOKEN_PARAM = /([?&](token|state)=)[^&"\s]+/g;
export const norm = (value) => typeof value === "string" ? value.replace(ORIGIN, "<origin>").replace(UUID, "<uuid>").replace(HEX64, "<hex64>").replace(ISO, "<ts>").replace(TOKEN_PARAM, "$1<token>")
  : Array.isArray(value) ? value.map(norm) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /^(qrToken|accessCode|token|code)$/.test(k) && typeof v === "string" ? "<secret>" : /_ms$/.test(k) && typeof v === "number" ? "<ms>" : norm(v)])) : value;

export async function capture(response) {
  const type = response.headers.get("content-type") ?? "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  const binary = /application\/(pdf|vnd\.openxmlformats)/.test(type);
  let body;
  if (binary) body = { binaryLength: bytes.length, magic: Buffer.from(bytes.slice(0, 4)).toString("hex") };
  else { const text = new TextDecoder().decode(bytes); try { body = JSON.parse(text); } catch { body = text; } }
  return {
    status: response.status,
    contentType: type || null,
    cacheControl: response.headers.get("cache-control"),
    location: response.headers.get("location"),
    contentDisposition: response.headers.get("content-disposition"),
    setCookie: response.headers.getSetCookie(),
    body,
    raw: binary ? null : body,
    diagnostics: { portal: response.headers.get("x-shared-api-portal"), stripped: response.headers.get("x-shared-api-stripped") },
  };
}
export const comparable = (r) => norm({ status: r.status, contentType: r.contentType, cacheControl: r.cacheControl, location: r.location, contentDisposition: r.contentDisposition, setCookie: r.setCookie, body: r.body });
