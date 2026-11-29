export class ZoomTokenCache {
  #tokens = new Map();

  get(providerAccountKey, now = Date.now(), safetyWindowMs = 60_000, credentials) {
    const cached = this.#tokens.get(providerAccountKey);
    return cached && cached.credentials === credentials && cached.expiresAt > now + safetyWindowMs ? cached.token : null;
  }

  set(providerAccountKey, token, expiresAt, credentials) {
    this.#tokens.set(providerAccountKey, { token, expiresAt, credentials });
  }

  clear(providerAccountKey) {
    if (providerAccountKey) this.#tokens.delete(providerAccountKey);
    else this.#tokens.clear();
  }
}
