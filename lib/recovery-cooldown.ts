// A neutral per-browser, per-email request cooldown, independent of account existence
// and recovery purpose. Account-bound database throttling remains authoritative.
export function recoveryCooldown(request: Request, key: string, now = Date.now()) {
  const name = `bp_recovery_${key}`;
  const raw = request.headers.get('cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(`${name}=`))?.slice(name.length + 1);
  const deadline = Number(raw ?? 0);
  return { name, deadline: Number.isFinite(deadline) && deadline > now && deadline <= now + 30_000 ? deadline : 0 };
}
export function recoveryCooldownResponse(name: string, deadline: number, now = Date.now()) {
  return {
    body: { resendAvailableInSeconds: Math.max(0, Math.ceil((deadline - now) / 1000)), remainingMs: Math.max(0, deadline - now) },
    headers: { 'Cache-Control': 'no-store', ...(deadline > now ? { 'Set-Cookie': `${name}=${deadline}; Path=/api/auth/account-recovery; Max-Age=30; HttpOnly; SameSite=Strict; Secure` } : {}) },
  };
}
