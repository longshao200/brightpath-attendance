import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { displayTeam, moveTeacher, orderUpdate, sameMembers } from "../lib/class-teacher-order.ts";

test("move in either direction without mutating the roster", () => {
  const team = ["a", "b", "c"];
  assert.deepEqual(moveTeacher(team, "c", 0), ["c", "a", "b"]);
  assert.deepEqual(moveTeacher(team, "a", 2), ["b", "c", "a"]);
  assert.equal(moveTeacher(team, "a", -1), team);
  assert.deepEqual(team, ["a", "b", "c"]);
  assert.equal(sameMembers(team, ["a","a","c"]), false);
  assert.throws(() => orderUpdate("one", ["a","a"]));
});

test("same-time inserts retain manual order after reload without changing other classes", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE class_teachers(class_id TEXT, teacher_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(class_id,teacher_id));
    INSERT INTO class_teachers(class_id,teacher_id) VALUES ('one','a'),('one','z'),('one','b'),('two','a');`);
  db.exec(readFileSync(new URL("../drizzle/0034_class_teacher_display_order.sql",import.meta.url),"utf8"));
  const read = () => displayTeam(db.prepare("SELECT * FROM class_teachers ORDER BY created_at,teacher_id").all(),"one").map(row=>row.teacher_id);
  const save = ids => {
    const {sql,args} = orderUpdate("one",ids);
    return db.prepare(sql).run(...args).changes;
  };
  assert.deepEqual(read(), ["a","b","z"]);
  assert.equal(save(["z","b","a"]),3);
  assert.deepEqual(read(), ["z","b","a"]);
  assert.equal(save(["a","b","x"]),0);
  assert.equal(save(["a","b"]),0);
  assert.deepEqual(read(), ["z","b","a"]);
  db.exec("DELETE FROM class_teachers WHERE teacher_id='z'");
  assert.deepEqual(read(), ["b","a"]);
  assert.equal(db.prepare("SELECT display_order FROM class_teachers WHERE class_id='two'").get().display_order,null);
  db.close();
});
