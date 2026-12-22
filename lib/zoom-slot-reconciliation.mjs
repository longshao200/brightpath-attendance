export function shouldReconcileZoomSlot({ changedSlotIds, classSlotId, current, providerAccountKey, providerMappingStatus, desiredTopic }) {
  if (desiredTopic !== undefined && current?.zoom_topic_snapshot !== desiredTopic) return true;
  if (changedSlotIds === undefined) return true;
  if (changedSlotIds.includes(String(classSlotId))) return true;
  if (!current || String(current.provider_account_key) !== String(providerAccountKey)) return true;
  return current.reconciliation_state !== "MATCHED" || providerMappingStatus !== "ACTIVE";
}
