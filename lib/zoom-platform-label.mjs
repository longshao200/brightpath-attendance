import { platformLabel } from './platform.mjs';
import { persistedClassZoomAccount } from './class-zoom-account.mjs';
import { ZOOM_PROVIDER_ACCOUNTS } from './zoom-provider-accounts.mjs';

const labels = Object.fromEntries(ZOOM_PROVIDER_ACCOUNTS.map(({ key, shortLabel }) => [key, shortLabel]));

/** Presentation only: never infer a booking's account from its Class default. */
export function linkedPlatformLabel(row, data) {
  if (row.platform_type !== 'ZOOM') return platformLabel(row);
  if (row.provider_account_key) return labels[row.provider_account_key] ?? 'Zoom';
  if (row.type && row.type !== 'REGULAR') return 'Zoom';
  const classId = String(row.class_id ?? row.id);
  const slots = data.weeklySlots.filter(slot => String(slot.class_id) === classId && slot.status === 'ACTIVE');
  const accountFor = slotId => persistedClassZoomAccount({
    classId, slotId, platformType: 'ZOOM', hasWeeklySlots: slots.length > 0,
    mappings: data.slotProviderMappings.filter(mapping => mapping.status === 'ACTIVE'),
    legacyMappings: data.legacyZoomMappings, allowLegacyFallback: true,
  });
  if (row.type === 'REGULAR') return labels[accountFor(row.class_slot_id)] ?? 'Zoom';
  // A Class can have independent slots on multiple accounts. Show their labels;
  // choosing the first slot would misrepresent the linked accounts.
  const accounts = slots.length
    ? slots.filter(slot => slot.platform_type === 'ZOOM').map(slot => accountFor(slot.id))
    : [accountFor(null)];
  const names = [...new Set(accounts.map(account => labels[account] ?? 'Zoom'))];
  return names.length ? names.join(' / ') : 'Zoom';
}
