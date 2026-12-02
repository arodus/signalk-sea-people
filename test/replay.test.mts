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
  const worker = (options?: Parameters<typeof replayWorker>[4]) =>
    replayWorker(
      queue,
      owner,
      api,
      async (from, through) =>
        history.filter(
          (f) => Date.parse(f.t) >= from && Date.parse(f.t) <= through,
        ),
      options,
    );
  return {
    api,
    trips,
    add,
    worker,
    history,
    get queue() {
      return queue;
    },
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
test("an open passage streams fixes, pauses at a pending arrival and waits to save", async (t) => {
  const f = fixture(t);
  const id = f.queue.begin(owner, at(0));
  const step = f.worker({
    automatic: true,
    now: () => Date.parse(at(10)),
    visibility: "following",
  });
  const fix = (n: number) => ({ t: at(n), lat: 1, lon: 2 + n / 100 });
  f.history.push(fix(0));
  assert.equal(await step(), "started");
  assert.equal(await step(), "uploaded");
  assert.equal(await step(), "waiting");
  f.history.push(fix(1), fix(2), fix(3));
  f.queue.remember(owner, {
    motion: "stopped",
    since: Date.parse(at(2)),
    timestamp: Date.parse(at(2)),
  });
  assert.equal(await step(), "uploaded");
  assert.equal(f.queue.next(owner)?.cursor, Date.parse(at(2)));
  assert.equal(await step(), "waiting");
  assert.deepEqual(f.trips, []);
  f.queue.finish(id, at(2));
  const save = f.api.save;
  f.api.save = (visibility) => {
    assert.equal(visibility, "following");
    return save(visibility);
  };
  assert.equal(await step(), "saved");
  assert.deepEqual(f.trips, [[at(0), at(1), at(2)]]);
});

test("an explicit discard skips offline trips and stops only the associated remote trip", async (t) => {
  const f = fixture(t);
  const step = f.worker();
  const offline = f.queue.begin(owner, at(0));
  f.queue.finish(offline, at(1), "discard");
  f.api.status = async () => {
    throw new Error("unexpected API call");
  };
  assert.equal(await step(), "discarded");
  const id = f.queue.begin(owner, at(10));
  f.history.push({ t: at(10), lat: 1, lon: 2 });
  f.api.status = async () => ({
    status: "idle",
    heldByThisKey: false,
    trackingSince: null,
  });
  assert.equal(await step(), "started");
  f.queue.finish(id, at(11), "discard");
  f.api.status = async () => ({
    status: "tracking",
    heldByThisKey: true,
    trackingSince: at(1),
  });
  let discarded = 0;
  f.api.discard = async () => {
    discarded++;
    return { status: "idle" };
  };
  assert.equal(await step(), "discarded");
  assert.equal(discarded, 1);
  assert.deepEqual(f.trips, []);
  assert.equal(await step(), "waiting");
});

test("rate limits leave start, upload and save retryable after restart", async (t) => {
  const f = fixture(t);
  f.add(0);
  let step = f.worker();
  const reject = async () => {
    throw Object.assign(new Error("limited"), {
      status: 429,
      code: "rate_limited",
    });
  };
  const start = f.api.start;
  f.api.start = reject;
  await assert.rejects(step(), /limited/);
  step = f.restart();
  f.api.start = start;
  assert.equal(await step(), "started");
  const upload = f.api.upload;
  f.api.upload = reject;
  await assert.rejects(step(), /limited/);
  assert.equal(f.queue.next(owner)?.cursor, null);
  f.api.upload = upload;
  assert.equal(await step(), "uploaded");
  const save = f.api.save;
  f.api.save = reject;
  await assert.rejects(step(), /limited/);
  step = f.restart();
  f.api.save = save;
  assert.equal(await step(), "saved");
});

test("a filtered track that SeaPeople cannot save stays open for review", async (t) => {
  const f = fixture(t);
  f.add(0);
  const step = f.worker();
  await step();
  await step();
  f.api.save = async () => {
    throw Object.assign(new Error("insufficient"), {
      status: 409,
      code: "not_enough_points",
    });
  };
  assert.equal(await step(), "review");
  assert.match(f.queue.next(owner)?.reviewReason ?? "", /fewer than two/);
  assert.equal((await f.api.status()).status, "tracking");
  assert.equal(await f.restart()(), "review");
});

test("a session occupied before start and a subsequent same-key session are left untouched", async (t) => {
  const f = fixture(t);
  f.add(0);
  const step = f.worker();
  const status = f.api.status;
  f.api.status = async () => ({
    status: "tracking",
    heldByThisKey: false,
    trackingSince: at(0),
  });
  assert.equal(await step(), "occupied");
  f.api.status = status;
  assert.equal(await step(), "started");
  f.api.status = async () => ({
    status: "tracking",
    heldByThisKey: true,
    trackingSince: at(2),
  });
  assert.equal(await step(), "review");
  assert.equal(f.queue.next(owner)?.cursor, null);
});

test("shutdown during track lookup prevents new remote operations", async (t) => {
  const f = fixture(t);
  f.add(0);
  const controller = new AbortController();
  const step = replayWorker(
    f.queue,
    owner,
    f.api,
    async () => {
      controller.abort();
      return f.history;
    },
    { signal: controller.signal },
  );
  await assert.rejects(step(), { name: "AbortError" });
  assert.equal((await f.api.status()).status, "idle");
  assert.equal(f.queue.next(owner)?.phase, "queued");
});

test("a discard requested while a queued start is checking remote status stays local", async (t) => {
  const f = fixture(t);
  const id = f.queue.begin(owner, at(0));
  f.history.push({ t: at(0), lat: 1, lon: 2 });
  const status = f.api.status;
  f.api.status = async () => {
    f.queue.finish(id, at(1), "discard");
    return status();
  };
  const step = f.worker();
  assert.equal(await step(), "waiting");
  assert.equal(await step(), "discarded");
  assert.equal((await status()).status, "idle");
});

test("an ambiguous start never claims an unassociated session on restart", async (t) => {
  const f = fixture(t);
  f.add(0);
  const start = f.api.start;
  f.api.start = async () => {
    await start();
    throw new Error("connection lost");
  };
  await assert.rejects(f.worker()(), /connection lost/);
  assert.equal(await f.restart()(), "review");
  assert.equal(f.queue.next(owner)?.cursor, null);
});
test("backdated arrival saves the already-uploaded tail and excludes later fixes", async (t) => {
  const f = fixture(t);
  const id = f.queue.begin(owner, at(0));
  f.history.push({ t: at(0), lat: 1, lon: 2 }, { t: at(2), lat: 1, lon: 2.01 });
  const step = f.worker();
  assert.equal(await step(), "started");
  assert.equal(await step(), "uploaded");
  f.history.push({ t: at(3), lat: 1, lon: 2.02 });
  f.queue.finish(id, at(1));
  assert.equal(await step(), "saved");
  assert.deepEqual(f.trips, [[at(0), at(2)]]);
});

test("logs zero accepted positions separately from the acknowledged upload cursor", async (t) => {
  const f = fixture(t);
  f.add(0);
  const logs: string[] = [];
  f.api.upload = async () => ({ accepted: 0 });
  const step = f.worker({ log: { debug: (s) => logs.push(s), error() {} } });
  assert.equal(await step(), "started");
  assert.equal(await step(), "uploaded");
  assert.match(
    logs.join("\n"),
    /upload acknowledged, submitted=2, accepted=0, cursor=/,
  );
  assert.equal(f.queue.next(owner)?.cursor, Date.parse(at(1)));
});
