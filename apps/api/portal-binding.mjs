// Portal-side Service Binding forwarding for the future Teacher / Admin frontend
// Workers (Phase 3B-1A). Forwards the original Request unchanged and returns the
// upstream Response unchanged; a failed binding invocation becomes a generic 502
// with a correlation ID. Raw exception details are logged, never returned.
export async function forwardToSharedApi(request, api, log = console) {
  try {
    return await api.fetch(request);
  } catch (error) {
    const correlationId = crypto.randomUUID();
    log.error("shared_api_binding_failed", { correlationId, errorType: error instanceof Error ? error.name : "unknown" });
    return Response.json(
      { error: "BrightPath is temporarily unavailable. Please retry.", correlationId },
      { status: 502, headers: { "cache-control": "private, no-store", "x-brightpath-correlation-id": correlationId } },
    );
  }
}
