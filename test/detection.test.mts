import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { passageDetector } from "../src/detection.mts";
import type { StateSample } from "../src/detection.mts";
import { PassageQueue } from "../src/queue.mts";
import plugin from "../src/plugin.mts";

const owner = { user: "user", key: "key" };
const settings = {
  departureSeconds: 60,
  arrivalSeconds: 600,
  stateMaxAgeSeconds: 900,
};
const sample = (value: unknown, seconds: number) => ({
  value,
  timestamp: new Date(seconds * 1000).toISOString(),
});

test("boundaries use effective state times and survive propulsion changes and restart", (t) => {
  const q = new PassageQueue(":memory:");
  t.after(() => q.close());
  let detector = passageDetector(q, owner, settings);
  function send(value: unknown, sec: number) {
    detector.observe(sample(value, sec), sec * 1000);
    detector.tick(sec * 1000);
  }
  send("sailing", 10);
  send("motoring", 40);
  detector = passageDetector(q, owner, settings);
  detector.observe(sample("motoring", 40), 69_000);
  detector.tick(69_000);
  assert.equal(q.next(owner), undefined);
  detector.tick(70_000);
  send("drifting", 100);
  send("anchored", 200);
  send("sailing", 300);
  send("moored", 400);
  detector.tick(999_999);
  assert.equal(q.next(owner)?.arrival, null);
  detector.tick(1_000_000);
  assert.equal(q.next(owner)?.departure, 10_000);
  assert.equal(q.next(owner)?.arrival, 400_000);
  send("motoring", 1100);
  detector.tick(1_160_000);
  assert.equal(q.latest(owner)?.departure, 1_100_000);
  assert.equal(q.next(owner)?.departure, 10_000);
});

test("stale, future, missing and out-of-order state cannot close a passage", (t) => {
  const q = new PassageQueue(":memory:");
  t.after(() => q.close());
  const d = passageDetector(q, owner, {
    departureSeconds: 0,
    arrivalSeconds: 60,
    stateMaxAgeSeconds: 30,
  });
  d.observe(sample("motoring", 0), 0);
  d.tick(0);
  d.observe(sample("moored", 10), 10_000);
  d.tick(10_000);
  d.tick(80_000);
  d.observe(sample("moored", 80), 80_000);
  d.tick(80_000);
  d.observe(sample("anchored", 1000), 81_000);
  d.tick(81_000);
  d.observe(undefined, 82_000);
  d.tick(82_000);
  d.observe(sample(null, 90), 90_000);
  d.tick(90_000);
  d.observe(sample("moored", 60), 91_000);
  d.tick(91_000);
  assert.equal(q.latest(owner)?.arrival, null);
  for (const sec of [100, 125, 150, 160]) {
    d.observe(sample("moored", sec), sec * 1000);
    d.tick(sec * 1000);
  }
  assert.equal(q.latest(owner)?.arrival, 100_000);
});

test("plugin reload preserves the active passage and isolates a changed credential", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sea-people-"));
  let listener: ((state: StateSample) => void) | undefined;
  let state: StateSample | undefined;
  const statuses: string[] = [];
  const p = plugin({
    getDataDirPath: () => directory,
    getSelfPath: () => state,
    streambundle: {
      getSelfBus(path) {
        assert.equal(path, "navigation.state");
        return {
          onValue(fn) {
            assert.equal(listener, undefined);
            listener = fn;
            return () => {
              listener = undefined;
            };
          },
        };
      },
    },
    debug() {},
    error() {},
    setPluginStatus: (s) => statuses.push(s),
    setPluginError: (s) => assert.fail(s),
  });
  t.after(() => {
    p.stop();
    rmSync(directory, { recursive: true, force: true });
  });
  const start = (key: string) =>
    p.start({ apiKey: key, departureSeconds: 0, arrivalSeconds: 0 });
  const first = "spk_fixture_one";
  const second = "spk_fixture_two";
  const principal = (key: string) => ({
    user: "",
    key: createHash("sha256").update(key).digest("hex"),
  });
  start(first);
  const now = Math.floor(Date.now() / 1000) - 30;
  state = sample("sailing", now);
  listener!(state);
  p.stop();
  assert.equal(listener, undefined);
  start(first);
  state = sample("anchored", now + 10);
  listener!(state);
  start(second);
  state = sample("motoring", now + 20);
  listener!(state);
  p.stop();
  assert.ok(statuses.includes("Recording passage boundaries"));
  const q = new PassageQueue(join(directory, "passages.sqlite"));
  try {
    assert.equal(q.latest(principal(first))?.id, q.next(principal(first))?.id);
    assert.equal(q.next(principal(first))?.arrival, (now + 10) * 1000);
    assert.equal(q.next(principal(second))?.departure, (now + 20) * 1000);
    assert.equal(q.next(principal(second))?.arrival, null);
  } finally {
    q.close();
  }
});

test("dismissing a mobile-ended passage waits for a confirmed arrival before tracking again", (t) => {
  const q = new PassageQueue(":memory:");
  t.after(() => q.close());
  const options = {
    departureSeconds: 1,
    arrivalSeconds: 5,
    stateMaxAgeSeconds: 10,
  };
  let detector = passageDetector(q, owner, options);
  function send(value: unknown, sec: number) {
    detector.observe(sample(value, sec), sec * 1000);
    detector.tick(sec * 1000);
  }
  send("sailing", 10);
  detector.tick(11_000);
  const first = q.next(owner)!;
  q.transition(first, "review");
  q.dismissReviewed(owner, first.id, new Date(12_000).toISOString());
  detector = passageDetector(q, owner, options);
  send("motoring", 30);
  detector.tick(31_000);
  send("anchored", 32);
  send("sailing", 34);
  detector.tick(35_000);
  assert.equal(q.latest(owner)?.id, first.id);
  assert.equal(q.controlsPaused(owner), true);
  send("anchored", 36);
  send("moored", 40);
  detector.tick(41_000);
  assert.equal(q.controlsPaused(owner), false);
  detector = passageDetector(q, owner, options);
  send("motoring", 50);
  detector.tick(51_000);
  assert.equal(q.next(owner)?.departure, 50_000);
});
