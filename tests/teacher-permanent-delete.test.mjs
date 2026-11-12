import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const api = await readFile(new URL("../app/api/app/route.ts", import.meta.url), "utf8");
// Legacy website UI = shared workspace core + Main Admin module (Phase 4 portal separation).
const page = (await readFile(new URL("../components/workspace/brightpath-workspace.tsx", import.meta.url), "utf8")) + "\n" + (await readFile(new URL("../components/admin/main-admin-workspace.tsx", import.meta.url), "utf8"));

test("Teacher daily lifecycle uses Remove wording and a non-destructive backend action", () => {
  const remove = api.match(/case "delete_teacher"[\s\S]*?case "permanent_delete_teacher"/)?.[0] ?? "";
  assert.match(remove, /case "remove_teacher"/);
  assert.match(remove, /UPDATE teachers SET status='DISABLED'/);
  assert.doesNotMatch(remove, /DELETE FROM teachers/);
  assert.match(page, /Remove Teacher\?/);
  assert.match(page, /action: "remove_teacher"/);
  assert.doesNotMatch(page, /Archive Teacher|Teacher archived|> Archive</);
});
