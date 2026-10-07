export function persistedClassZoomAccount({ classId, slotId, platformType, hasWeeklySlots, mappings, legacyMappings, allowLegacyFallback = false }) {
  if (platformType !== "ZOOM") return "";
  const exact = mappings.find((mapping) => String(mapping.slot_id) === String(slotId) && mapping.provider === "ZOOM");
  if (exact?.provider_account_key) return String(exact.provider_account_key);
  if (!allowLegacyFallback || hasWeeklySlots) return "";
  const candidates = legacyMappings.filter((mapping) => String(mapping.class_id) === String(classId) && Number(mapping.mapping_count) === 1);
  return candidates.length === 1 ? String(candidates[0].provider_account_key ?? "") : "";
}