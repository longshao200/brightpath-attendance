/** Remove only absent-value jurisdiction metadata reconstructed by Wrangler. */
export function normalizeR2StrictBinding(binding) {
  if (!Object.hasOwn(binding, "jurisdiction") || binding.jurisdiction !== undefined) return { ...binding };
  const normalized = { ...binding };
  delete normalized.jurisdiction;
  return normalized;
}

export function r2StrictBindingsEqual(local, remote) {
  return JSON.stringify(normalizeR2StrictBinding(local)) === JSON.stringify(normalizeR2StrictBinding(remote));
}
