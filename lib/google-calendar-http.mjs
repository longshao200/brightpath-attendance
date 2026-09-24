/** Make a Google JSON request without including response details in errors. */
export class GoogleRequestError extends Error {
  constructor(status, reason = null) {
    super("google_request_failed");
    this.status = status;
    this.reason = reason;
  }
}

function safeGoogleReason(payload) {
  const reason = payload?.error?.errors?.[0]?.reason;
  return typeof reason === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(reason) ? reason : null;
}

export async function safeGoogleJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      // Some Google failures have no JSON body. Status alone is still safe.
    }
    throw new GoogleRequestError(response.status, safeGoogleReason(payload));
  }
  return response.json();
}

/** Optional display metadata must never prevent a valid token from connecting. */
export async function optionalGoogleJson(url, init) {
  try {
    return await safeGoogleJson(url, init);
  } catch {
    return null;
  }
}
