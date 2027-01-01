import { appRouteSource, homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import test from "node:test";

const api = await appRouteSource();
const page = await homePageSource();

test("Teacher daily lifecycle uses Remove wording and a non-destructive backend action", () => {
  const remove = api.match(/case "delete_teacher"[\s\S]*?case "permanent_delete_teacher"/)?.[0] ?? "";
  assert.match(remove, /case "remove_teacher"/);
  assert.match(remove, /UPDATE teachers SET status='DISABLED'/);
  assert.doesNotMatch(remove, /DELETE FROM teachers/);
  assert.match(page, /Remove Teacher\?/);
  assert.match(page, /action: "remove_teacher"/);
  assert.doesNotMatch(page, /Archive Teacher|Teacher archived|> Archive</);
});
