import assert from "node:assert/strict";
import test from "node:test";
import { tracksReader, signalKTracksReader } from "../src/tracks.mts";
const server = new URL("http://localhost:3000");
test("reads bounded, timestamped segments in order and resumes beyond a full batch", async () => {
  const iso = (n: number) => new Date(n).toISOString();
  const reader = tracksReader(server, async (input) => {
    const url = new URL(String(input));
    assert.equal(url.pathname, "/signalk/v1/api/self/track");
    assert.equal(url.searchParams.get("times"), "true");
    assert.equal(url.searchParams.get("to"), iso(1002));
    const stamps = Array.from({ length: 1004 }, (_, i) => iso(i)).reverse();
    const segments = [stamps.slice(0, 4), stamps.slice(4)];
    return Response.json({
      type: "MultiLineString",
      coordinates: segments.map((line) => line.map(() => [-62, 15])),
      times: segments,
    });
  });
  const first = await reader(1, 1001);
  assert.equal(first.length, 1000);
  assert.deepEqual(first[0], { t: iso(1), lat: 15, lon: -62 });
  assert.deepEqual(
    (await reader(Date.parse(first.at(-1)!.t) + 1, 1001)).map((f) => f.t),
    [iso(1001)],
  );
});
test("missing timestamps fail rather than closing the passage", async () => {
  const reader = tracksReader(server, async () =>
    Response.json({ type: "MultiLineString", coordinates: [] }),
  );
  await assert.rejects(reader(0, 1), /timestamped/);
});

test("native Tracks API reads the recording across gaps and ignores imports and other vessels", async () => {
  const iso = (n: number) => new Date(n).toISOString();
  const feature = (t: number, extra: Record<string, unknown> = {}) => ({
    type: "Feature",
    geometry: { type: "MultiLineString", coordinates: [[[4, 5]]] },
    properties: { isSelf: true, coordTimes: [[iso(t)]], ...extra },
  });
  const windows: number[][] = [];
  const reader = signalKTracksReader({
    async getTrackApi(id) {
      assert.equal(id, "tracks");
      return {
        async getTracks(q) {
          assert.deepEqual(q.contexts, ["vessels.self"]);
          assert.equal(q.times, true);
          assert.equal(q.simplify, false);
          windows.push([q.from.epochMilliseconds, q.to.epochMilliseconds]);
          const start = q.from.epochMilliseconds;
          return {
            type: "FeatureCollection",
            features:
              start === 3600000
                ? []
                : [
                    feature(start),
                    feature(start + 1, { imported: iso(1) }),
                    feature(start + 2, { isSelf: false }),
                  ],
          };
        },
      };
    },
  });
  assert.deepEqual(await reader(0, 7200000), [
    { lon: 4, lat: 5, t: iso(0) },
    { lon: 4, lat: 5, t: iso(7200000) },
  ]);
  assert.deepEqual(windows, [
    [0, 3600000],
    [3600000, 7200000],
    [7200000, 7200001],
  ]);
});

test("missing registry provider uses the local v1 endpoint, propagating missing timestamp or access errors", async () => {
  const reader = signalKTracksReader(
    {
      async getTrackApi() {
        throw new Error("Track api provider 'tracks' not found");
      },
    },
    {
      server: new URL("http://127.0.0.1:3210"),
      request: async (input, init) => {
        assert.equal(new URL(String(input)).origin, "http://127.0.0.1:3210");
        assert.equal(init?.redirect, "error");
        assert.equal(new Headers(init?.headers).get("authorization"), null);
        return new Response(null, { status: 401 });
      },
    },
  );
  await assert.rejects(reader(1000, 4000), /Signal K Tracks returned HTTP 401/);
});

test("shutdown cancels a pending native read without waiting for the provider", async () => {
  const stop = new AbortController();
  const started = Promise.withResolvers<void>();
  const native = Promise.withResolvers<unknown>();
  const reader = signalKTracksReader(
    {
      async getTrackApi() {
        return {
          async getTracks() {
            started.resolve();
            return native.promise;
          },
        };
      },
    },
    { signal: stop.signal },
  );
  const pending = reader(1000, 4000);
  await started.promise;
  stop.abort();
  await assert.rejects(pending, { name: "AbortError" });
  native.reject(new Error("late error"));
});

test("native telemetry uses aligned numeric samples in SeaPeople units", async () => {
  const iso = (n: number) => new Date(n).toISOString();
  const speed = "navigation.speedOverGround";
  const course = "navigation.courseOverGroundTrue";
  const props = {
    isSelf: true,
    coordTimes: [
      [iso(1), iso(2)],
      [iso(3), iso(4)],
    ],
    appliedProperties: [speed, course],
    values: {
      [speed]: [
        [0, 100],
        [null, 101],
      ],
      [course]: [
        [Math.PI / 2, 2 * Math.PI],
        ["", -1],
      ],
    } as Record<string, unknown>,
  };
  const reader = signalKTracksReader({
    async getTrackApi() {
      return {
        async getTracks(q) {
          assert.deepEqual(q.properties, [speed, course]);
          return {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "MultiLineString",
                  coordinates: [
                    [
                      [1, 2],
                      [1, 2],
                    ],
                    [
                      [1, 2],
                      [1, 2],
                    ],
                  ],
                },
                properties: props,
              },
            ],
          };
        },
      };
    },
  });
  const fixes = await reader(1, 4);
  assert.deepEqual(
    fixes.map(({ sog, cog }) => [sog, cog]),
    [
      [0, 90],
      [100, 360],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
  props.values[speed] = [[1, 2], [3]];
  props.appliedProperties = [speed];
  assert.deepEqual(
    await reader(1, 4),
    [1, 2, 3, 4].map((n) => ({ t: iso(n), lon: 1, lat: 2 })),
  );
});
