import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassageQueue, type Fix } from "../src/queue.mts";
import { replayWorker, type Tracking } from "../src/replay.mts";

const owner = { user: "test-user", key: "test-key-id" };
const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
function fixture(t: import("node:test").TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "passage-"));
  const path = join(dir, "queue.sqlite");
  let queue = new PassageQueue(path);
  t.after(() => {
    queue.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let active = false;
  let session = 0;
  const trips: string[][] = [];
  let current = new Set<string>();
  const api: Tracking = {
    async status() {
      return {
        status: active ? "tracking" : "idle",
        heldByThisKey: active,
        trackingSince: active ? at(session) : null,
      };
    },
    async start() {
      assert.equal(active, false);
      active = true;
      current = new Set();
      return { trackingSince: at(++session) };
    },
    async upload(fixes: Fix[]) {
      const before = current.size;
      for (const f of fixes) current.add(f.t);
      return { accepted: current.size - before };
    },
    async save() {
      assert.ok(active);
      active = false;
      trips.push([...current]);
      return { status: "idle" };
    },
  };
  const history: Fix[] = [];
  function add(n: number, count = 2) {
    const id = queue.begin(owner, at(n));
    for (let i = 0; i < count; i++)
      history.push({ t: at(n + i), lat: 1, lon: 2 + i / 1000 });
    queue.finish(id, at(n + 1));
  }
  const worker = () =>
    replayWorker(queue, owner, api, async (from, through) =>
      history.filter(
        (f) => Date.parse(f.t) >= from && Date.parse(f.t) <= through,
      ),
    );
  return {
    api,
    trips,
    add,
    worker,
    restart() {
      queue.close();
      queue = new PassageQueue(path);
      return worker();
    },
  };
}
test("two offline passages survive restart after a lost upload response", async (t) => {
  const f = fixture(t);
  f.add(0);
  f.add(10);
  let step = f.worker();
  await step();
  const upload = f.api.upload;
  f.api.upload = async (fixes) => {
    await upload(fixes);
    throw new Error("lost response");
  };
  await assert.rejects(step(), /lost response/);
  f.api.upload = upload;
  step = f.restart();
  for (let i = 0; i < 5; i++) await step();
  assert.deepEqual(f.trips, [
    [at(0), at(1)],
    [at(10), at(11)],
  ]);
  assert.equal(await step(), "waiting");
});
test("completion from the mobile app preserves the queue for review", async (t) => {
  const f = fixture(t);
  f.add(0);
  const step = f.worker();
  await step();
  await step();
  await f.api.save();
  assert.equal(await step(), "review");
  assert.equal(await f.restart()(), "review");
  assert.equal(f.trips.length, 1);
});
test("lost save response blocks replay of this and subsequent passages", async (t) => {
  const f = fixture(t);
  f.add(0);
  f.add(10);
  const step = f.worker();
  await step();
  await step();
  const save = f.api.save;
  f.api.save = async () => {
    await save();
    throw new Error("timeout");
  };
  await assert.rejects(step(), /timeout/);
  assert.equal(await f.restart()(), "review");
  assert.equal(f.trips.length, 1);
});

test("a simplified one-point passage stays local for review", async (t) => {
  const f = fixture(t);
  f.add(0, 1);
  assert.equal(await f.worker()(), "review");
  assert.equal((await f.api.status()).status, "idle");
});
