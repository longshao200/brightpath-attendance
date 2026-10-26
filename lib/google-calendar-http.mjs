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

export async function safeGoogleJson(url, init, timeoutMs = 0, transport = globalThis.fetch) {
  if (!timeoutMs) return googleJsonResponse(url, init, transport);
  const controller = new AbortController();
  const abort = () => controller.abort(init?.signal?.reason);
  if (init?.signal?.aborted) abort();
  else init?.signal?.addEventListener('abort', abort, { once: true });
  let timer;
  try {
    return await Promise.race([googleJsonResponse(url, { ...init, signal: controller.signal }, transport), new Promise((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new GoogleRequestError(0, 'REQUEST_TIMEOUT')); }, timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
    init?.signal?.removeEventListener('abort', abort);
  }
}

async function googleJsonResponse(url, init, transport) {
  const response = await transport(url, init);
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
