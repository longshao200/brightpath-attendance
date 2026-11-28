import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const helper = await readFile(new URL("../lib/zoom-api.ts", import.meta.url), "utf8");
const worker = await readFile(new URL("../worker/index.ts", import.meta.url), "utf8");
const wrangler = await readFile(new URL("../wrangler.staging.jsonc", import.meta.url), "utf8");

test("staging declares both Zoom Server-to-Server OAuth binding sets", () => {
  for (const binding of ["ZOOM_ACCOUNT_ID", "ZOOM_CLIENT_ID", "ZOOM_CLIENT_SECRET", "ZOOM_ACCOUNT_2_ACCOUNT_ID", "ZOOM_ACCOUNT_2_CLIENT_ID", "ZOOM_ACCOUNT_2_CLIENT_SECRET"]) {
    assert.match(worker, new RegExp(`${binding}\\?: string`));
    assert.match(wrangler, new RegExp(`"${binding}"`));
  }
});

test("Zoom OAuth uses account credentials without leaking its token", () => {
  assert.match(helper, /grant_type: "account_credentials"/);
  assert.match(helper, /account_id: accountId/);
  assert.match(helper, /authorization: `Basic \$\{credentials\}`/);
  assert.match(helper, /console\.info\("zoom_token_scope_check", \{ providerAccountKey, freshToken:true,/);
  assert.doesNotMatch(helper, /console\.(?:log|info|warn|error)\([^;]*(?:access_token|clientSecret|credentials)/);
  assert.doesNotMatch(helper, /INSERT\s+INTO|localStorage|sessionStorage/i);
  assert.match(helper, /return \{ status: response\.status, token: payload\.access_token \}/);
});

test("Zoom helper exposes only ID-based CRUD operations", () => {
  for (const operation of ["listZoomUsers", "createZoomMeeting", "getZoomMeeting", "updateZoomMeeting", "deleteZoomMeeting"]) {
    assert.match(helper, new RegExp(`export async function ${operation}`));
  }
  assert.match(helper, /`\/meetings\/\$\{meetingId\}`/);
  assert.doesNotMatch(helper, /start_url/);
  const createOperation = helper.slice(helper.indexOf("export async function createZoomMeeting"), helper.indexOf("export async function getZoomMeeting"));
  assert.match(createOperation, /type: input\.meetingType \?\? \(input\.recurrence \? 8 : 2\)/);
  assert.match(createOperation, /repeat_interval/);
  assert.doesNotMatch(createOperation, /passcode|password|start_url/);
});

test("Zoom failures retain only safe status and numeric provider code", () => {
  assert.match(helper, /class ZoomApiError extends Error/);
  assert.match(helper, /response\.status, await safeZoomError\(response\)/);
  assert.doesNotMatch(helper, /response\.text|JSON\.stringify\(payload\)|payload\.message/);
});
