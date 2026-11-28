import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassageQueue } from "../src/queue.mts";

const local = { user: "", key: "fingerprint" };
const real = { user: "user-a", key: "key-id-a" };
const other = { user: "user-b", key: "key-id-b" };
const at = (min: number) => new Date(min * 60_000).toISOString();

test("legacy queue binds offline boundaries, fixes and progress to a verified identity across restarts", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "queue-bind-"));
  const path = join(dir, "passages.sqlite");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE passages(id INTEGER PRIMARY KEY, user TEXT, key TEXT, departure INTEGER, arrival INTEGER, phase TEXT DEFAULT 'queued', since TEXT, cursor INTEGER);
  CREATE TABLE fixes(passage INTEGER, time INTEGER, payload TEXT);
  INSERT INTO passages VALUES(1,'','fingerprint',0,60000,'uploading','session',0);
  INSERT INTO fixes VALUES(1,60000,'{"lat":1,"lon":2,"t":"1970-01-01T00:01:00.000Z"}');`);
  old.close();
  let q = new PassageQueue(path);
  try {
    const n = q.beginControlled(local, at(2));
    q.finishControlled(local, n, at(3), "discard");
    const evidence = { motion: "stopped", since: 100, timestamp: 300 } as const;
    q.remember(local, evidence);
    q.remember(real, { ...evidence, timestamp: 200 });
    assert.equal(q.bindOwner(local.key, real), true);
    assert.equal(q.bindOwner(local.key, real), false);
    assert.throws(() => q.bindOwner(local.key, other), /different identity/);
    assert.equal(q.next(other), undefined);
    q.close();
    q = new PassageQueue(path);
    assert.deepEqual({ ...q.evidence(local) }, evidence);
    assert.deepEqual(q.evidence(local), q.evidence(real));
    assert.equal(q.controlsPaused(local), true);
    const first = q.next(real)!;
    assert.equal(first.id, 1);
    assert.equal(first.action, "save");
    assert.equal(first.since, "session");
    const [fix] = q.legacyBatch(first)!;
    q.acknowledge(first, fix);
    assert.throws(() => q.acknowledge(first, fix), /changed/);
    q.saved(q.next(real)!);
    assert.equal(q.next(local)?.action, "discard");
    q.discarded(q.next(real)!);
    assert.equal(q.next(local), undefined);
    const next = q.beginControlled(local, at(6));
    assert.equal(q.beginControlled(real, at(7)), next);
    assert.equal(q.controlsPaused(real), false);
    assert.equal(q.next(real)?.id, next);
  } finally {
    q.close();
  }
});

test("overlapping histories remain isolated and binding has no partial effects", (t) => {
  const q = new PassageQueue(":memory:");
  t.after(() => q.close());
  const one = q.begin(local, at(1));
  const two = q.begin(real, at(2));
  assert.throws(() => q.bindOwner(local.key, real), /Overlapping/);
  assert.equal(q.latest(local)?.id, one);
  assert.equal(q.latest(real)?.id, two);
  q.finish(one, at(1.5));
  assert.equal(q.bindOwner(local.key, real), true);
  assert.equal(q.latest(local)?.id, two);
  assert.equal(q.next(real)?.id, one);
});
test("only the exact reviewed head can be dismissed, retaining its reason and closing an open boundary", (t) => {
  const q = new PassageQueue(":memory:");
  t.after(() => q.close());
  const id = q.beginControlled(real, at(1));
  assert.throws(() => q.dismissReviewed(real, id, at(2)), /not awaiting/);
  q.review(q.next(real)!, "Remote session no longer present");
  assert.throws(() => q.dismissReviewed(other, id, at(2)), /not awaiting/);
  assert.throws(() => q.dismissReviewed(real, id + 1, at(2)), /not awaiting/);
  q.dismissReviewed(real, id, at(2));
  assert.equal(q.latest(real)?.phase, "dismissed");
  assert.equal(q.latest(real)?.arrival, 120_000);
  assert.equal(
    q.latest(real)?.reviewReason,
    "Remote session no longer present",
  );
  assert.equal(q.controlsPaused(real), true);
  assert.equal(q.next(real), undefined);
});
