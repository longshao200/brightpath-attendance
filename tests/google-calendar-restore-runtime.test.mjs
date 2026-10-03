import assert from "node:assert/strict";
import test from "node:test";
import { reconcileGoogleEvent } from "../lib/google-calendar-reconcile.mjs";
import { googleEventIdForLesson } from "../lib/google-calendar-event.mjs";

class ProviderError extends Error { constructor(status) { super(String(status)); this.status = status; } }
const event = { summary: "Runtime restore fixture" };

for (const missingStatus of [404, 410]) {
  test(`stale provider mapping returning ${missingStatus} rotates identity and recreates`, async () => {
    const calls = [];
    const request = async (url, init) => {
      calls.push({ url, method: init.method, body: init.body });
      if (calls.length === 1) throw new ProviderError(missingStatus);
      return { id: "generation-two" };
    };
    let rotations = 0;
    const result = await reconcileGoogleEvent({ request, baseUrl: "https://google.test/events", headers: {}, event, existingEventId: "deleted-event", eventIdForAttempt: "generation-one", rotateAttempt: async () => { rotations += 1; return "generation-two"; } });
    assert.equal(result.id, "generation-two");
    assert.deepEqual(calls.map(({ method }) => method), ["PATCH", "POST"]);
    assert.match(calls[1].body, /"id":"generation-two"/);
    assert.equal(rotations, 1);
  });
}

test("retry after provider creation but before mapping persistence patches exactly one event", async () => {
  const calls = [];
  const request = async (url, init) => {
    calls.push({ url, method: init.method });
    if (init.method === "POST") throw new ProviderError(409);
    return { id: "stable-generation" };
  };
  const result = await reconcileGoogleEvent({ request, baseUrl: "https://google.test/events", headers: {}, event, existingEventId: null, eventIdForAttempt: "stable-generation", rotateAttempt: async () => assert.fail("must not rotate a live conflict") });
  assert.equal(result.id, "stable-generation");
  assert.deepEqual(calls.map(({ method }) => method), ["POST", "PATCH"]);
});

test("a deleted deterministic tombstone rotates again instead of retrying it forever", async () => {
  const methods = [];
  let rotation = 0;
  const request = async (_url, init) => {
    methods.push(init.method);
    if (methods.length === 1) throw new ProviderError(409);
    if (methods.length === 2) throw new ProviderError(410);
    return { id: "fresh-generation" };
  };
  const result = await reconcileGoogleEvent({ request, baseUrl: "https://google.test/events", headers: {}, event, existingEventId: null, eventIdForAttempt: "deleted-generation", rotateAttempt: async () => { rotation += 1; return "fresh-generation"; } });
  assert.equal(result.id, "fresh-generation");
  assert.deepEqual(methods, ["POST", "PATCH", "POST"]);
  assert.equal(rotation, 1);
});

test("a 200 cancelled tombstone is not mistaken for a restored visible event", async () => {
  const methods = [];
  const request = async (_url, init) => {
    methods.push(init.method);
    if (methods.length === 1) return { id: "old-event", status: "cancelled" };
    return { id: "fresh-event", status: "confirmed" };
  };
  const result = await reconcileGoogleEvent({ request, baseUrl: "https://google.test/events", headers: {}, event, existingEventId: "old-event", eventIdForAttempt: "old-generation", rotateAttempt: async () => "fresh-generation" });
  assert.equal(result.id, "fresh-event");
  assert.deepEqual(methods, ["PATCH", "POST"]);
});

test("lesson identity stays stable while each persisted mapping generation is idempotent", () => {
  const first = googleEventIdForLesson("lesson-123", "mapping-one");
  assert.equal(first, googleEventIdForLesson("lesson-123", "mapping-one"));
  assert.notEqual(first, googleEventIdForLesson("lesson-123", "mapping-two"));
});
