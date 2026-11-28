import assert from "node:assert/strict";
import test from "node:test";
import { tracksReader } from "../src/tracks.mts";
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
