import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const route = await readFile(new URL("../app/api/internal/zoom-connectivity/route.ts", import.meta.url), "utf8");
const runner = await readFile(new URL("../lib/zoom-connectivity-test.ts", import.meta.url), "utf8");

test("Zoom connectivity runner is staging-only and Main Admin actor-only", () => {
  assert.match(route, /runtime\.ENVIRONMENT !== "staging"/);
  assert.match(route, /user\.role !== "MAIN_ADMIN"/);
  assert.match(route, /user\.actorRole !== "MAIN_ADMIN"/);
  assert.match(route, /user\.viewingAsTeacher/);
  assert.match(route, /request\.headers\.get\("origin"\) !== requestUrl\.origin/);
  assert.match(route, /body\.confirmation !== CONFIRMATION/);
});

test("runner performs one exact-ID create, read, update, read, delete, and final read", () => {
  assert.equal((runner.match(/createZoomMeeting\(/g) ?? []).length, 1);
  assert.equal((runner.match(/updateZoomMeeting\(/g) ?? []).length, 1);
  assert.equal((runner.match(/getZoomMeeting\(ZOOM_ACCOUNT_1, token, meetingId\)/g) ?? []).length, 3);
  assert.equal((runner.match(/deleteZoomMeeting\(ZOOM_ACCOUNT_1, token, meetingId\)/g) ?? []).length, 2);
  assert.match(runner, /\[BRIGHTPATH TEST\] Zoom API Connectivity/);
  assert.match(runner, /error\.status !== 404 && error\.zoomCode !== 3001/);
  assert.doesNotMatch(runner, /listZoomMeetings|start_url|recurrence/);
});

test("runner verifies the created meeting and limits failure responses to safe metadata", () => {
  assert.match(runner, /meeting\.topic !== expected\.topic/);
  assert.match(runner, /meeting\.host_id !== expected\.hostId/);
  assert.match(runner, /sameInstant\(meeting\.start_time, expected\.startTime\)/);
  assert.match(route, /providerStatus: error\.status, providerCode: error\.zoomCode/);
  assert.match(route, /zoom_connectivity_cleanup_failed/);
  assert.match(runner, /ZoomConnectivityCleanupError/);
  assert.doesNotMatch(route + runner, /console\.|authorization|access_token|clientSecret|ZOOM_CLIENT/);
});
