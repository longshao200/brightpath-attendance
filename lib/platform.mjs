export const PLATFORM_LABELS = {
  ZOOM: "Zoom",
  GOOGLE_MEET: "Google Meet",
  MICROSOFT_TEAMS: "Microsoft Teams",
  OTHER: "Other",
};

export function normalizePlatform(type, otherName) {
  const platformType = String(type ?? "").toUpperCase();
  if (!(platformType in PLATFORM_LABELS)) throw new Error("Select a valid Platform.");
  const platformOtherName = String(otherName ?? "").trim();
  if (platformType === "OTHER" && !platformOtherName) throw new Error("Other Platform is required.");
  return { platformType, platformOtherName: platformType === "OTHER" ? platformOtherName : null };
}

export function platformLabel(row) {
  const type = String(row.platform_type ?? "");
  if (type === "OTHER") return String(row.platform_other_name ?? row.location ?? "Other");
  return PLATFORM_LABELS[type] ?? String(row.location ?? "Other");
}
