function hasStatus(error, ...statuses) {
  return error && typeof error === "object" && statuses.includes(error.status);
}

class DeletedEventError extends Error {
  constructor() { super("provider_event_deleted"); this.status = 410; }
}

function requireLiveEvent(value) {
  if (value?.status === "cancelled") throw new DeletedEventError();
  return value;
}

/**
 * Reconcile one mapped BrightPath lesson without provider discovery.
 * A deleted Google event leaves a tombstone, so its custom event ID cannot be
 * reused. rotateAttempt persists a new mapping generation before POST.
 */
export async function reconcileGoogleEvent({ request, baseUrl, headers, event, existingEventId, eventIdForAttempt, rotateAttempt }) {
  if (existingEventId) {
    try {
      return requireLiveEvent(await request(`${baseUrl}/${encodeURIComponent(existingEventId)}`, { method: "PATCH", headers, body: JSON.stringify(event) }));
    } catch (error) {
      if (!hasStatus(error, 404, 410)) throw error;
      eventIdForAttempt = await rotateAttempt();
    }
  }

  const create = async (eventId) => {
    try {
      return requireLiveEvent(await request(baseUrl, { method: "POST", headers, body: JSON.stringify({ id: eventId, ...event }) }));
    } catch (error) {
      if (!hasStatus(error, 409)) throw error;
      return requireLiveEvent(await request(`${baseUrl}/${encodeURIComponent(eventId)}`, { method: "PATCH", headers, body: JSON.stringify(event) }));
    }
  };

  try {
    return await create(eventIdForAttempt);
  } catch (error) {
    // A prior generation can itself be a deleted tombstone. Rotate once more;
    // the persisted generation makes subsequent retries idempotent.
    if (!hasStatus(error, 404, 410)) throw error;
    return create(await rotateAttempt());
  }
}
