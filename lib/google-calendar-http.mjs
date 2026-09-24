/** Make a Google JSON request without including response details in errors. */
export class GoogleRequestError extends Error {
  constructor(status) {
    super("google_request_failed");
    this.status = status;
  }
}

export async function safeGoogleJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) throw new GoogleRequestError(response.status);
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
