import { homePageSource } from './support/app-source.mjs';
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await homePageSource();
const zoom = await readFile(new URL("../components/zoom-schedule.tsx", import.meta.url), "utf8");

test("scheduling mutations use one authoritative dependency-aware refresh path", () => {
  const post = page.match(/async function post[\s\S]*?async function openReportLesson/)?.[0] ?? "";
  for (const action of ["add_class", "edit_class", "schedule_lesson", "cancel_lesson", "remove_class", "restore_class", "permanent_delete_class"]) {
    assert.match(post, new RegExp(`schedulingActions[\\s\\S]*?${action}`));
  }
  assert.match(post, /payload\.action === "cancel_lesson"[\s\S]*?applyLessonCancellation\(current, result\)/);
  assert.match(post, /payload\.action === "cancel_lesson"[\s\S]*?void load\(version\)\.then/);
  assert.match(zoom, /onOccurrenceCancelled\?\.\(result\)/);
  assert.match(zoom, /setData\(current => applyScheduleResult\(current,result,selected\)\)/);
  assert.match(zoom, /\+\+loadVersion\.current/);
  const load = page.slice(page.indexOf("const load = useCallback"), page.indexOf("useEffect", page.indexOf("const load = useCallback")));
  assert.match(load, /if \(version !== dataVersion\.current\) return/);
  assert.match(load, /if \(sequence !== loadSequence\.current \|\| signal\?\.aborted\) return/);
});

test("authoritative loads rebind selected entities by identity and deletion closes stale detail", () => {
  assert.match(page, /setSelectedClass\(\(current\) => current[\s\S]*?find\(\(row(?:: Record<string, unknown>)?\) => String\(row\.id\) === String\(current\.id\)\) \?\? null/);
  assert.match(page, /setSelectedStudent\(\(current\) => current[\s\S]*?result\.students\.find/);
  assert.match(page, /setSelectedTeacher\(\(current\) => current[\s\S]*?result\.teachers\.find/);
});

test("mutations never force a full-page reload", () => {
  assert.doesNotMatch(page, /(?:window\.)?location\.reload\s*\(/);
});
