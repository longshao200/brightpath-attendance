export class ZoomTokenCache {
  #tokens = new Map();

  get(providerAccountKey, now = Date.now(), safetyWindowMs = 60_000) {
    const cached = this.#tokens.get(providerAccountKey);
    return cached && cached.expiresAt > now + safetyWindowMs ? cached.token : null;
  }

  set(providerAccountKey, token, expiresAt) {
    this.#tokens.set(providerAccountKey, { token, expiresAt });
  }

  clear(providerAccountKey) {
    if (providerAccountKey) this.#tokens.delete(providerAccountKey);
    else this.#tokens.clear();
  }
}
