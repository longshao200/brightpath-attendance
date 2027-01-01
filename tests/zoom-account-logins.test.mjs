import { homePageSource } from './support/app-source.mjs';
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import {
  ZOOM_LOGIN_ACCOUNTS, decryptZoomPassword, encryptZoomPassword, listZoomLoginsForAdmin, listZoomLoginsForTeacher,
  removeZoomLogin, revealZoomPassword, saveZoomLogin, zoomLoginStorageMissing,
} from "../lib/zoom-account-logins.ts";

const KEY = Buffer.alloc(32, 7).toString("base64");
const OTHER_KEY = Buffer.alloc(32, 9).toString("base64");
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// The same prepare/bind/first/all/run/batch surface the Worker database adapter offers.
function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE teachers(id TEXT PRIMARY KEY, english_name TEXT NOT NULL, chinese_name TEXT, status TEXT NOT NULL);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY, account_id TEXT, action TEXT NOT NULL, entity_type TEXT, entity_id TEXT, metadata TEXT, created_at TEXT NOT NULL);
    INSERT INTO teachers VALUES ('lim','Ms Lim',NULL,'ACTIVE'),('tan','Mr Tan','陈老师','ACTIVE'),('wong','Ms Wong',NULL,'ACTIVE'),('old','Mr Old',NULL,'DISABLED');`);
  for (const part of read("drizzle/0035_zoom_account_logins.sql").split("--> statement-breakpoint")) sqlite.exec(part);
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...args), success: true, meta: { changes: 0 } }),
    run: async () => { const result = sqlite.prepare(sql).run(...args); return { results: [], success: true, meta: { changes: Number(result.changes) } }; },
    exec: () => /^\s*select/i.test(sql) ? { results: sqlite.prepare(sql).all(...args), success: true, meta: { changes: 0 } } : { results: [], success: true, meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } },
  });
  const db = {
    prepare: sql => statement(sql),
    batch: async list => {
      sqlite.exec("BEGIN");
      try { const results = list.map(item => item.exec()); sqlite.exec("COMMIT"); return results; }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
  };
  return { sqlite, db };
}

const teacher = id => ({ kind: "TEACHER", accountId: `account-${id}`, teacherId: id });
const admin = { kind: "MAIN_ADMIN", accountId: "admin" };

test("only the three visible Zoom accounts can hold login details", () => {
  assert.deepEqual(ZOOM_LOGIN_ACCOUNTS.map(account => account.label), ["Zoom Account 1", "Zoom Account 2", "Zoom Account 3"]);
  assert.deepEqual(ZOOM_LOGIN_ACCOUNTS.map(account => account.key), ["ZOOM_ACCOUNT_1", "ZOOM_ACCOUNT_4", "ZOOM_ACCOUNT_3"]);
  for (const path of ["drizzle/0035_zoom_account_logins.sql", "drizzle-postgres/0041_zoom_account_logins.sql"]) {
    const sql = read(path);
    assert.match(sql, /'ZOOM_ACCOUNT_1','ZOOM_ACCOUNT_3','ZOOM_ACCOUNT_4'/);
    assert.doesNotMatch(sql, /ZOOM_ACCOUNT_2|REFERENCES/);
  }
  const postgres = read("drizzle-postgres/0041_zoom_account_logins.sql");
  assert.match(postgres, /zoom_account_logins ENABLE ROW LEVEL SECURITY/);
  assert.match(postgres, /REVOKE ALL ON brightpath\.zoom_account_login_viewers FROM anon, authenticated/);
});

test("passwords are encrypted, bound to their account and unreadable with another key", async () => {
  const sealed = await encryptZoomPassword(KEY, "ZOOM_ACCOUNT_1", "Secret-123");
  assert.ok(!sealed.ciphertext.includes("Secret-123"));
  assert.equal(await decryptZoomPassword(KEY, "ZOOM_ACCOUNT_1", sealed.ciphertext, sealed.iv), "Secret-123");
  await assert.rejects(decryptZoomPassword(KEY, "ZOOM_ACCOUNT_3", sealed.ciphertext, sealed.iv), { code: "ZOOM_LOGIN_DECRYPT_FAILED" });
  await assert.rejects(decryptZoomPassword(OTHER_KEY, "ZOOM_ACCOUNT_1", sealed.ciphertext, sealed.iv), { code: "ZOOM_LOGIN_DECRYPT_FAILED" });
  await assert.rejects(encryptZoomPassword(undefined, "ZOOM_ACCOUNT_1", "x"), { status: 503, code: "ZOOM_LOGIN_KEY_MISSING" });
  await assert.rejects(encryptZoomPassword("c2hvcnQ=", "ZOOM_ACCOUNT_1", "x"), { code: "ZOOM_LOGIN_KEY_MISSING" });
});

test("a Teacher sees and reveals only the accounts the Main Admin ticked", async () => {
  const { sqlite, db } = database();
  await saveZoomLogin(db, KEY, "admin", { accountKey: "ZOOM_ACCOUNT_1", loginEmail: " zoom1@gmail.com ", password: "Pass-One", teacherIds: ["lim", "tan"] });
  await saveZoomLogin(db, KEY, "admin", { accountKey: "ZOOM_ACCOUNT_3", loginEmail: "zoom3@gmail.com", password: "Pass-Three", teacherIds: ["lim"] });
  const stored = sqlite.prepare("SELECT * FROM zoom_account_logins").all();
  assert.ok(stored.every(row => !JSON.stringify(row).includes("Pass-")));

  assert.deepEqual((await listZoomLoginsForTeacher(db, "lim")).map(row => [row.label, row.loginEmail]), [["Zoom Account 1", "zoom1@gmail.com"], ["Zoom Account 3", "zoom3@gmail.com"]]);
  assert.deepEqual((await listZoomLoginsForTeacher(db, "tan")).map(row => row.key), ["ZOOM_ACCOUNT_1"]);
  assert.deepEqual(await listZoomLoginsForTeacher(db, "wong"), []);
  assert.ok(!JSON.stringify(await listZoomLoginsForTeacher(db, "lim")).includes("Pass-"));

  assert.equal(await revealZoomPassword(db, KEY, teacher("tan"), "ZOOM_ACCOUNT_1"), "Pass-One");
  await assert.rejects(revealZoomPassword(db, KEY, teacher("tan"), "ZOOM_ACCOUNT_3"), { status: 403 });
  await assert.rejects(revealZoomPassword(db, KEY, teacher("wong"), "ZOOM_ACCOUNT_1"), { status: 403 });
  await assert.rejects(revealZoomPassword(db, KEY, teacher("lim"), "ZOOM_ACCOUNT_2"), { status: 400 });
  assert.equal(await revealZoomPassword(db, KEY, admin, "ZOOM_ACCOUNT_3"), "Pass-Three");

  const views = sqlite.prepare("SELECT account_id,entity_id,metadata FROM audit_logs WHERE action='ZOOM_ACCOUNT_PASSWORD_VIEWED' ORDER BY rowid").all();
  assert.deepEqual(views.map(row => [row.account_id, row.entity_id]), [["account-tan", "ZOOM_ACCOUNT_1"], ["admin", "ZOOM_ACCOUNT_3"]]);
  assert.ok(sqlite.prepare("SELECT metadata FROM audit_logs").all().every(row => !row.metadata.includes("Pass-")));
});

test("unticking or disabling a Teacher removes access at once", async () => {
  const { sqlite, db } = database();
  await saveZoomLogin(db, KEY, "admin", { accountKey: "ZOOM_ACCOUNT_4", loginEmail: "zoom2@gmail.com", password: "Pass-Two", teacherIds: ["lim", "tan"] });
  await saveZoomLogin(db, KEY, "admin", { accountKey: "ZOOM_ACCOUNT_4", loginEmail: "zoom2@gmail.com", teacherIds: ["lim"] });
  await assert.rejects(revealZoomPassword(db, KEY, teacher("tan"), "ZOOM_ACCOUNT_4"), { status: 403 });
  assert.equal(await revealZoomPassword(db, KEY, teacher("lim"), "ZOOM_ACCOUNT_4"), "Pass-Two", "blank password keeps the saved one");
  sqlite.exec("UPDATE teachers SET status='DISABLED' WHERE id='lim'");
  await assert.rejects(revealZoomPassword(db, KEY, teacher("lim"), "ZOOM_ACCOUNT_4"), { status: 403 });
  assert.deepEqual(await listZoomLoginsForTeacher(db, "lim"), []);
});

test("Main Admin list shows who can view but never a password; bad input changes nothing", async () => {
  const { sqlite, db } = database();
  await saveZoomLogin(db, KEY, "admin", { accountKey: "ZOOM_ACCOUNT_1", loginEmail: "zoom1@gmail.com", password: "Pass-One", teacherIds: ["tan"] });
  const list = await listZoomLoginsForAdmin(db);
  assert.ok(!JSON.stringify(list).includes("Pass-One"));
  assert.deepEqual(list.accounts.map(row => [row.key, row.hasPassword, row.teacherIds]), [["ZOOM_ACCOUNT_1", true, ["tan"]], ["ZOOM_ACCOUNT_4", false, []], ["ZOOM_ACCOUNT_3", false, []]]);
  assert.deepEqual(list.teachers.map(row => row.id), ["tan", "lim", "wong"], "active Teachers by name; disabled Teachers are not offered");

  for (const [input, code] of [
    [{ accountKey: "ZOOM_ACCOUNT_2", loginEmail: "a@gmail.com", password: "x", teacherIds: [] }, "ZOOM_LOGIN_ACCOUNT_INVALID"],
    [{ accountKey: "ZOOM_ACCOUNT_3", loginEmail: "not-an-email", password: "x", teacherIds: [] }, "ZOOM_LOGIN_EMAIL_INVALID"],
    [{ accountKey: "ZOOM_ACCOUNT_3", loginEmail: "a@gmail.com", password: "", teacherIds: [] }, "ZOOM_LOGIN_PASSWORD_REQUIRED"],
    [{ accountKey: "ZOOM_ACCOUNT_1", loginEmail: "a@gmail.com", password: "x", teacherIds: ["old"] }, "ZOOM_LOGIN_TEACHER_UNAVAILABLE"],
    [{ accountKey: "ZOOM_ACCOUNT_1", loginEmail: "a@gmail.com", password: "x", teacherIds: "tan" }, "ZOOM_LOGIN_TEACHERS_INVALID"],
  ]) await assert.rejects(saveZoomLogin(db, KEY, "admin", input), { code });
  await assert.rejects(saveZoomLogin(db, undefined, "admin", { accountKey: "ZOOM_ACCOUNT_1", loginEmail: "a@gmail.com", password: "new", teacherIds: ["lim"] }), { code: "ZOOM_LOGIN_KEY_MISSING" });
  assert.equal(await revealZoomPassword(db, KEY, admin, "ZOOM_ACCOUNT_1"), "Pass-One");
  assert.deepEqual(sqlite.prepare("SELECT teacher_id FROM zoom_account_login_viewers").all().map(row => row.teacher_id), ["tan"]);

  await removeZoomLogin(db, "admin", "ZOOM_ACCOUNT_1");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM zoom_account_login_viewers").get().n, 0);
  await assert.rejects(revealZoomPassword(db, KEY, teacher("tan"), "ZOOM_ACCOUNT_1"), { status: 403 });
  await assert.rejects(revealZoomPassword(db, KEY, admin, "ZOOM_ACCOUNT_1"), { status: 404 });
  assert.deepEqual(sqlite.prepare("SELECT action FROM audit_logs ORDER BY rowid").all().map(row => row.action), ["ZOOM_ACCOUNT_LOGIN_SAVED", "ZOOM_ACCOUNT_PASSWORD_VIEWED", "ZOOM_ACCOUNT_LOGIN_REMOVED"]);
});

test("missing tables are reported as not ready instead of a crash", () => {
  assert.equal(zoomLoginStorageMissing(new Error("no such table: zoom_account_logins")), true);
  assert.equal(zoomLoginStorageMissing(new Error('relation "brightpath.zoom_account_login_viewers" does not exist')), true);
  assert.equal(zoomLoginStorageMissing(new Error("no such table: teachers")), false);
});

test("routes check permissions on the server and never cache responses", () => {
  const list = read("app/api/zoom-account-logins/route.ts");
  const reveal = read("app/api/zoom-account-logins/reveal/route.ts");
  for (const verb of ["PUT", "DELETE"]) assert.match(list.slice(list.indexOf(`function ${verb}`)), /if \(!isMainAdmin\(user\)\) return Response\.json\(\{ error: "Only the Main Admin/);
  assert.match(list, /const isMainAdmin = \(user: AppUser\) => user\.role === "MAIN_ADMIN" && user\.actorRole === "MAIN_ADMIN"/);
  assert.match(reveal, /export async function POST/);
  assert.doesNotMatch(reveal, /export async function GET/);
  for (const source of [list, reveal]) assert.match(source, /"Cache-Control": "private, no-store"/);
  const removal = read("lib/teacher-permanent-removal.ts");
  assert.match(removal, /DELETE FROM zoom_account_login_viewers WHERE teacher_id=\$teacher/);
  const page = homePageSource();
  assert.match(page, /user\.role === "TEACHER" && user\.teacherId && <TeacherZoomLogins key=\{user\.teacherId\}\/>/);
  assert.match(page, /user\.role === "MAIN_ADMIN" && user\.actorRole === "MAIN_ADMIN" && <AdminZoomLogins\/>/);
  const ui = read("components/zoom-account-logins.tsx");
  assert.doesNotMatch(ui, /col-span-2/, "the Main Admin card is the same size as the other Settings cards");
  assert.match(ui, /function TeacherAccessDialog/, "Teacher access is one table, not a button grid per account");
  assert.match(ui, /disabled=\{!account\.hasPassword \|\| busy\}/, "only accounts that are set up can be given to Teachers");
  assert.match(ui, /loginEmail: account\.loginEmail, password: "", teacherIds: ticks\[account\.key\]/, "saving access keeps the stored password");
});
