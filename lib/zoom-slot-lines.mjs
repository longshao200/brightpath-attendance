/**
 * Class Detail Zoom lines: weekly rows that share one meeting on one account are one line.
 * A row that is not healthy keeps its own line, so its weekday stays visible.
 */
export function zoomSlotLines(slotInfo, expectedTopic) {
  const lines = new Map();
  for (const { slot, mapping } of slotInfo) {
    const healthy = mapping?.status === 'ACTIVE' && (mapping.zoom_topic_snapshot === undefined || mapping.zoom_topic_snapshot === expectedTopic);
    const meetingId = healthy ? String(mapping.external_resource_id).replace(/^zoom-series:(\d+):.*$/, '$1') : '';
    const key = healthy ? `${mapping.provider_account_key ?? ''}:${meetingId}` : `slot:${slot.id}`;
    const weekday = Number(slot.weekday);
    const line = lines.get(key);
    if (!line) lines.set(key, { key, slotId: String(slot.id), weekdays: [weekday], accountKey: mapping?.provider_account_key, healthy, meetingId });
    else if (!line.weekdays.includes(weekday)) line.weekdays.push(weekday);
  }
  return [...lines.values()];
}
