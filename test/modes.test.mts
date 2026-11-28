import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassageQueue } from "../src/queue.mts";
import { passageControls } from "../src/modes.mts";

const owner = { user: "", key: "fixture-key" };
const iso = (n: number) => new Date(n).toISOString();

test("manual tracking starts explicitly and adopts open passages across mode changes", (t) => {
  const queue = new PassageQueue(":memory:");
  t.after(() => queue.close());
  const manual = passageControls(queue, owner, "manual");
  manual.tick(100);
  assert.equal(queue.next(owner), undefined);
  const id = manual.start(200);
  const continuous = passageControls(queue, owner, "continuous");
  continuous.tick(300);
  assert.equal(manual.start(325), id);
  assert.equal(queue.latest(owner)?.departure, 200);
  assert.throws(() => manual.finish("discard", 350, id + 1), /matching/);
  assert.equal(manual.finish("save", 400, id), id);
  assert.equal(manual.finish("save", 450, id), id);
  assert.equal(queue.latest(owner)?.arrival, 400);
  assert.equal(queue.latest(owner)?.action, "save");
  assert.throws(() => manual.finish("discard", 460, id), /closed/);
  continuous.tick(500);
  assert.equal(queue.latest(owner)?.id, id);
});

test("continuous stop survives shutdown and restart, then explicit start resumes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "sea-people-mode-"));
  const path = join(dir, "queue.sqlite");
  let queue = new PassageQueue(path);
  t.after(() => {
    queue.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let control = passageControls(queue, owner, "continuous");
  control.tick(100);
  control.tick(150);
  const first = queue.latest(owner)!;
  assert.equal(first.departure, 100);
  assert.equal(first.arrival, null);
  control.finish("discard", 200);
  assert.equal(queue.latest(owner)?.action, "discard");
  queue.close();
  queue = new PassageQueue(path);
  control = passageControls(queue, owner, "continuous");
  control.tick(300);
  assert.equal(queue.latest(owner)?.id, first.id);
  assert.equal(queue.latest(owner)?.arrival, 200);
  const next = control.start(400);
  assert.notEqual(next, first.id);
  assert.equal(control.start(410), next);
  assert.equal(queue.controlsPaused(owner), false);
  assert.equal(queue.latest(owner)?.arrival, null);
});

test("mode switch into continuous adopts the open automatic passage and isolates owners", (t) => {
  const queue = new PassageQueue(":memory:");
  t.after(() => queue.close());
  const existing = queue.begin(owner, iso(10));
  const automatic = passageControls(queue, owner, "automatic");
  assert.throws(() => automatic.finish("discard", 20), /automatic/);
  const control = passageControls(queue, owner, "continuous");
  control.tick(30);
  assert.equal(queue.latest(owner)?.id, existing);
  control.finish("save", 40);
  const other = { user: "", key: "another-fixture" };
  passageControls(queue, other, "continuous").tick(50);
  assert.equal(queue.latest(other)?.departure, 50);
  assert.equal(queue.latest(owner)?.arrival, 40);
});
