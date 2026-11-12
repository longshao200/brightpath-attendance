import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));
const qrApi = await readFile(new URL("../app/api/qr/route.ts", import.meta.url), "utf8");

test("Live Attendance enlarges the same Session QR instead of copying a raw link", () => {
  assert.match(page, /<Maximize2 \/> Enlarge QR/);
  assert.match(page, /setEnlargedQr\(true\)/);
  assert.match(page, /Enlarged QR attendance code/);
  assert.match(page, /encodeURIComponent\(qrUrl\)/);
  assert.doesNotMatch(page, /Copy Check-in Link/);
});

test("Enlarged QR reflects Session and lesson-time availability", () => {
  assert.match(page, /sessionLive && isOpen && qrTimeValid/);
  assert.match(page, /Attendance is no longer open/);
  assert.match(page, /Student QR is no longer available/);
  assert.match(qrApi, /status='OPEN'/);
});

test("only success notices automatically dismiss after two seconds", () => {
  assert.match(page, /noticeKind !== "success"/);
  assert.match(page, /window\.setTimeout\(\(\) => setNotice\(""\), 2000\)/);
  assert.match(page, /showNotice\(err instanceof Error[\s\S]*"error"\)/);
  assert.match(page, /noticeKind==="success"/);
});
