export class ZoomTokenCache {
  get(providerAccountKey: string, now?: number, safetyWindowMs?: number): string | null;
  set(providerAccountKey: string, token: string, expiresAt: number): void;
  clear(providerAccountKey?: string): void;
}
