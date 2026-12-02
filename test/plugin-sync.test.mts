import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import type { StateSample } from "../src/detection.mts";
import plugin from "../src/plugin.mts";
import type { Fix } from "../src/queue.mts";

const epoch = Date.UTC(2026, 0, 1);
const token = "spk_synthetic_integration_fixture";

function fixture(t: TestContext) {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout", "setInterval"],
    now: epoch,
  });
  const directory = mkdtempSync(join(tmpdir(), "seapeople-plugin-"));
  let listener: ((sample: StateSample) => void) | undefined;
  let sample: StateSample | undefined;
  const errors: string[] = [];
  const debugLogs: string[] = [];
  const errorLogs: string[] = [];
  const gps: Fix[] = [];
  const saved: Fix[][] = [];
  const stops: unknown[] = [];
  const uploads: Fix[][] = [];
  let starts = 0;
  let online = true;
  let loseSaveResponse = false;
  let trackError: Error | undefined;
  let apiFailure: { status: number; body: unknown } | undefined;
  let retryAfter: number | undefined;
  const uploadAttempts: number[] = [];
  const requests: string[] = [];
  let trackingSince: string | null = null;
  let current: Fix[] = [];
  const app = {
    debug: (message: string) => debugLogs.push(message),
    error: (message: string) => errorLogs.push(message),
    getDataDirPath: () => directory,
    getTrackApi: async () => ({
      async getTracks(query: {
        from: { epochMilliseconds: number };
        to: { epochMilliseconds: number };
      }) {
        if (trackError) throw trackError;
        const points = gps.filter(
          (f) =>
            Date.parse(f.t) >= query.from.epochMilliseconds &&
            Date.parse(f.t) < query.to.epochMilliseconds,
        );
        return {
          type: "FeatureCollection",
          features: points.length
            ? [
                {
                  type: "Feature",
                  geometry: {
                    type: "MultiLineString",
                    coordinates: [points.map((p) => [p.lon, p.lat])],
                  },
                  properties: {
                    isSelf: true,
                    context: "vessels.test",
                    coordTimes: [points.map((p) => p.t)],
                  },
                },
              ]
            : [],
        };
      },
    }),
    getSelfPath: (path: string) =>
      path === "navigation.state" ? sample : undefined,
    streambundle: {
      getSelfBus: () => ({
        onValue(fn: typeof listener) {
          assert.equal(listener, undefined);
          listener = fn;
          return () => {
            listener = undefined;
          };
        },
      }),
    },
    setPluginStatus() {},
    setPluginError(message: string) {
      errors.push(message);
    },
  };
  const request: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    assert.equal(req.headers.get("authorization"), "Bearer " + token);
    if (!online) throw new TypeError("Mock network offline " + token);
    if (apiFailure)
      return Response.json(apiFailure.body, { status: apiFailure.status });
    const route = req.method + " " + new URL(req.url).pathname;
    requests.push(route);
    switch (route) {
      case "GET /api/v1/me":
        return Response.json({
          user: {
            id: "10000000-0000-4000-8000-000000000001",
            username: null,
            fullName: null,
          },
          key: { id: "10000000-0000-4000-8000-000000000002", name: "fixture" },
        });
      case "GET /api/v1/tracking":
        return Response.json({
          status: trackingSince ? "tracking" : "idle",
          trackingSince,
          heldByThisKey: trackingSince !== null,
          pointCount: current.length,
          lastPositionAt: current.at(-1)?.t ?? null,
          visibility: "hidden",
        });
      case "POST /api/v1/tracking/start":
        assert.equal(
          trackingSince,
          null,
          "started an additional remote session",
        );
        trackingSince = new Date().toISOString();
        starts++;
        return Response.json({ status: "tracking", trackingSince });
      case "POST /api/v1/positions": {
        assert.ok(trackingSince);
        uploadAttempts.push(Date.now());
        if (retryAfter !== undefined) {
          const seconds = retryAfter;
          retryAfter = undefined;
          return Response.json(
            { error: "rate_limited" },
            { status: 429, headers: { "Retry-After": String(seconds) } },
          );
        }
        const { positions } = (await req.json()) as { positions: Fix[] };
        assert.ok(positions.length > 0);
        uploads.push(positions);
        current.push(...positions);
        return Response.json({ accepted: positions.length });
      }
      case "POST /api/v1/tracking/stop": {
        const action = await req.json();
        stops.push(action);
        assert.ok(trackingSince);
        if (action.action === "save") {
          assert.ok(
            current.length >= 2,
            "saved before sufficient track points were uploaded",
          );
          saved.push(current);
        } else {
          assert.deepEqual(action, { action: "discard" });
        }
        current = [];
        trackingSince = null;
        if (loseSaveResponse)
          throw new TypeError("Lost save response " + token);
        return Response.json({ status: "idle" });
      }
      default:
        throw new Error("Unexpected mocked request: " + route);
    }
  };
  const deps = { request };
  let instance = plugin(app, deps);
  const config = {
    apiKey: token,
    departureSeconds: 0,
    arrivalSeconds: 0,
    uploadCron: "* * * * * *",
  };
  type Router = Parameters<typeof instance.registerWithRouter>[0];
  type Route = Parameters<Router["post"]>[1];
  const routes = new Map<string, Route>();
  function start(
    options: Partial<typeof config> & { mode?: "manual" | "continuous" } = {},
  ) {
    instance = plugin(app, deps);
    routes.clear();
    instance.registerWithRouter({
      post: (path: string, handler: Route) =>
        routes.set("POST " + path, handler),
      get: (path: string, handler: Route) => routes.set("GET " + path, handler),
    });
    instance.start({ ...config, ...options });
  }
  async function post(path: string, body?: { passageId?: number }) {
    const handler = routes.get("POST " + path);
    assert.ok(handler, "Missing POST " + path);
    let code = 200;
    let passageId: number | undefined;
    await handler(
      { body },
      {
        status(value: number) {
          code = value;
          return this;
        },
        json(value) {
          if (
            value &&
            typeof value === "object" &&
            "passageId" in value &&
            typeof value.passageId === "number"
          )
            passageId = value.passageId;
        },
      },
    );
    return { code, passageId };
  }
  function stop() {
    instance.stop();
    assert.equal(listener, undefined);
  }
  t.after(async () => {
    instance.stop();
    // An in-flight sync closes its SQLite handle after cancellation settles.
    await setImmediate();
    rmSync(directory, { recursive: true, force: true });
  });
  function state(value: string) {
    sample = { value, timestamp: new Date().toISOString() };
    assert.ok(listener);
    listener(sample);
  }
  function point() {
    const fix = {
      lat: 15.123456,
      lon: -62.987654 + gps.length * 0.01,
      t: new Date().toISOString(),
    };
    gps.push(fix);
    return fix;
  }
  async function advance(seconds = 1) {
    for (let i = 0; i < seconds; i++) {
      t.mock.timers.tick(1000);
      await setImmediate();
    }
  }
  async function until(check: () => boolean) {
    for (let i = 0; i < 300 && !check(); i++) await advance();
    assert.ok(
      check(),
      "timed out waiting for synchronization; plugin errors: " +
        errors.join(", "),
    );
  }
  return {
    start,
    post,
    stop,
    state,
    point,
    advance,
    until,
    stops,
    saved,
    uploads,
    uploadAttempts,
    requests,
    limitNextUpload(seconds: number) {
      retryAfter = seconds;
    },
    loseNextSaveResponse() {
      loseSaveResponse = true;
    },
    failTrackRead(error: Error) {
      trackError = error;
    },
    failApi(status: number, body: unknown) {
      apiFailure = { status, body };
    },
    errors,
    debugLogs,
    errorLogs,
    finishInApp() {
      assert.ok(trackingSince);
      saved.push(current);
      current = [];
      trackingSince = null;
    },
    setOnline(value: boolean) {
      online = value;
    },
    get starts() {
      return starts;
    },
  };
}

test("an automatic passage uploads underway, resumes after plugin restart and saves privately on arrival", async (t) => {
  const f = fixture(t);
  f.start();
  f.state("sailing");
  const first = f.point();
  await f.advance();
  const second = f.point();
  await f.until(() => f.uploads.flat().some((p) => p.t === second.t));
  f.stop();
  await f.advance(3);
  assert.equal(f.stops.length, 0);
  assert.equal(f.starts, 1);
  f.start();
  f.state("motoring");
  const third = f.point();
  await f.advance();
  f.state("moored");
  await f.until(() => f.saved.length === 1);
  assert.deepEqual(f.saved, [[first, second, third]]);
  assert.deepEqual(f.stops, [{ action: "save", visibility: "private" }]);
  assert.equal(f.starts, 1);
});

test("two automatic passages completed offline reconcile to separate trips after an offline restart", async (t) => {
  const f = fixture(t);
  f.setOnline(false);
  f.start();
  f.state("sailing");
  const first = f.point();
  await f.advance();
  const second = f.point();
  f.state("anchored");
  await f.advance();
  f.stop();
  f.start();
  f.state("motoring");
  const third = f.point();
  await f.advance();
  const fourth = f.point();
  f.state("moored");
  await f.advance();
  assert.equal(f.starts, 0);
  f.setOnline(true);
  await f.until(() => f.saved.length === 2);
  assert.deepEqual(f.saved, [
    [first, second],
    [third, fourth],
  ]);
  assert.equal(f.starts, 2);
  assert.deepEqual(
    f.stops,
    Array(2).fill({ action: "save", visibility: "private" }),
  );
});

test("finishing in the mobile app while underway does not reopen the remote session", async (t) => {
  const f = fixture(t);
  f.start();
  f.state("sailing");
  const first = f.point();
  await f.advance();
  const second = f.point();
  await f.until(() => f.uploads.flat().some((p) => p.t === second.t));
  f.finishInApp();
  await f.advance(61);
  f.stop();
  f.start();
  f.state("motoring");
  f.point();
  await f.advance(61);
  assert.deepEqual(f.saved, [[first, second]]);
  assert.deepEqual(f.stops, []);
  assert.equal(f.starts, 1);
});

test("manual discard requires the matching passage ID and clears only its own session", async (t) => {
  const f = fixture(t);
  f.start({ mode: "manual" });
  const started = await f.post("/start");
  assert.ok(started.code >= 200 && started.code < 300);
  assert.equal(typeof started.passageId, "number");
  f.point();
  await f.advance();
  const finalPoint = f.point();
  await f.until(() => f.uploads.flat().some((p) => p.t === finalPoint.t));
  assert.equal((await f.post("/discard")).code, 400);
  assert.equal(
    (await f.post("/discard", { passageId: started.passageId! + 1 })).code,
    409,
  );
  assert.deepEqual(f.stops, []);
  const discarded = await f.post("/discard", { passageId: started.passageId });
  assert.ok(discarded.code >= 200 && discarded.code < 300);
  await f.until(() => f.stops.length === 1);
  assert.deepEqual(f.stops, [{ action: "discard" }]);
  await f.advance(61);
  assert.deepEqual(f.saved, []);
  assert.equal(f.starts, 1);
});

test("rate limiting survives restart and retries the original positions after Retry-After", async (t) => {
  const f = fixture(t);
  f.limitNextUpload(90);
  f.start();
  f.state("sailing");
  const first = f.point();
  await f.advance();
  const second = f.point();
  await f.until(() => f.uploadAttempts.length === 1);
  const count = f.requests.length;
  await f.advance(10);
  f.stop();
  f.start();
  await f.advance(79);
  assert.equal(
    f.requests.length,
    count,
    "restart made an API request during cooldown",
  );
  assert.deepEqual(f.uploads, []);
  assert.equal(f.uploadAttempts.length, 1);
  await f.until(() => f.uploads.length > 0);
  assert.ok(f.uploadAttempts[1] - f.uploadAttempts[0] >= 90_000);
  assert.deepEqual(f.uploads.flat(), [first, second]);
  assert.match(
    f.errorLogs.join("\n"),
    /SeaPeople HTTP 429: rate_limited; retry on schedule after 90s/,
  );
  assert.match(
    f.debugLogs.join("\n"),
    /Rate-limit cooldown restored: retryAt=/,
  );
  assert.match(f.debugLogs.join("\n"), /Next synchronization:/);
});

test("the default sync schedule waits for the next ten-minute boundary", async (t) => {
  const f = fixture(t);
  await f.advance(570);
  f.start({ uploadCron: undefined });
  await f.advance(29);
  assert.deepEqual(f.requests, []);
  await f.advance();
  assert.ok(f.requests.includes("GET /api/v1/me"));
});

test("invalid sync schedules report a configuration error", async (t) => {
  const f = fixture(t);
  f.start({ uploadCron: "invalid" });
  assert.match(f.errors.at(-1) ?? "", /Invalid synchronization schedule/);
  assert.match(f.errorLogs.at(-1) ?? "", /Invalid synchronization schedule/);
  await f.advance();
  assert.deepEqual(f.requests, []);
});

test("native logs trace private save and resumed upload without credentials or coordinates", async (t) => {
  const f = fixture(t);
  f.start();
  f.state("sailing");
  f.point();
  await f.advance();
  const second = f.point();
  await f.until(() => f.uploads.flat().some((p) => p.t === second.t));
  f.stop();
  f.start();
  f.state("moored");
  await f.until(() => f.saved.length === 1);
  const log = f.debugLogs.join("\n");
  assert.match(log, /Plugin starting: mode=automatic, savedVisibility=private/);
  assert.match(log, /Local passage: .*"id":1.*"departure":.*"arrival":null/);
  assert.match(log, /Local passage: .*"id":1.*"arrival":\d+/);
  assert.match(log, /Passage 1: phase=queued -> starting/);
  assert.match(
    log,
    /Passage 1: upload acknowledged, submitted=\d+, accepted=\d+, cursor=\d+/,
  );
  assert.match(log, /Synchronization: passage=1, phase=uploading, cursor=\d+/);
  assert.match(
    log,
    /Passage 1: phase=uploading -> saving; requesting save visibility=private/,
  );
  assert.match(
    log,
    /Passage 1: save acknowledged \(remote idle\), visibility=private.*logbook entry not independently verified/,
  );
  assert.match(log, /Plugin stopping; remote session left intact/);
  assert.deepEqual(f.errorLogs, []);
  for (const secret of [
    token,
    createHash("sha256").update(token).digest("hex"),
    "10000000-0000-4000-8000-000000000001",
    "10000000-0000-4000-8000-000000000002",
    "15.123456",
    "-62.987654",
    "Authorization",
    "Bearer",
  ]) {
    assert.ok(!log.includes(secret), "Sensitive value leaked in native logs");
  }
});

test("unchanged recording state is not logged on every tick", async (t) => {
  const f = fixture(t);
  f.start();
  await f.advance(5);
  assert.equal(f.debugLogs.filter((s) => s.startsWith("Recording:")).length, 1);
  assert.equal(
    f.debugLogs.filter((s) => s.startsWith("Local passage:")).length,
    1,
  );
  f.state("sailing");
  await f.advance(5);
  assert.equal(f.debugLogs.filter((s) => s.startsWith("Recording:")).length, 2);
  assert.equal(
    f.debugLogs.filter((s) => s.startsWith("Local passage:")).length,
    2,
  );
});

test("lost save logs the request and retry then review, never a save acknowledgement", async (t) => {
  const f = fixture(t);
  f.loseNextSaveResponse();
  f.start();
  f.state("sailing");
  f.point();
  await f.advance();
  f.point();
  f.state("moored");
  await f.until(() => f.saved.length === 1);
  await f.until(() => f.errorLogs.some((s) => s.includes("paused for review")));
  await f.advance(5);
  assert.equal(
    f.errorLogs.filter((s) => s.includes("paused for review")).length,
    1,
  );
  assert.match(
    f.errorLogs.join("\n"),
    /Synchronization failed: passage=1, SeaPeople: network_error; retry on schedule after 1s/,
  );
  assert.match(f.debugLogs.join("\n"), /Unconfirmed saving operation/);
  assert.ok(!f.debugLogs.some((s) => s.includes("save acknowledged")));
  assert.equal(f.stops.length, 1);
  assert.ok(![...f.debugLogs, ...f.errorLogs].join("\n").includes(token));
});

test("native error logs retain API codes but omit response bodies", async (t) => {
  const f = fixture(t);
  f.start();
  f.failApi(403, {
    error: "feature_unavailable",
    message: "private response " + token,
  });
  await f.advance();
  assert.match(
    f.errorLogs.at(-1) ?? "",
    /SeaPeople HTTP 403: feature_unavailable/,
  );
  f.failApi(500, { error: token, message: "private response " + token });
  await f.advance();
  assert.match(f.errorLogs.at(-1) ?? "", /SeaPeople HTTP 500: request_failed/);
  assert.ok(![...f.debugLogs, ...f.errorLogs].join("\n").includes(token));
});

test("unknown Tracks failures cannot leak credentials or URLs into native logs", async (t) => {
  const f = fixture(t);
  f.start();
  f.state("sailing");
  f.failTrackRead(
    new Error("https://user:password@private-host/?key=" + token),
  );
  await f.until(() => f.errorLogs.length > 0);
  assert.match(
    f.errorLogs.join("\n"),
    /passage=1, Unexpected local error \(details omitted\)/,
  );
  assert.doesNotMatch(
    [...f.debugLogs, ...f.errorLogs].join("\n"),
    /private-host|password|spk_/,
  );
});
