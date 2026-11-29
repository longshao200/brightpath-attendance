export class ZoomTokenCache {
  get(providerAccountKey: string, now?: number, safetyWindowMs?: number, credentials?: string): string | null;
  set(providerAccountKey: string, token: string, expiresAt: number, credentials?: string): void;
  clear(providerAccountKey?: string): void;
}
