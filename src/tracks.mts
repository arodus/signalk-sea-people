import type { Fix } from "./queue.mts";

// Both bounds are inclusive. Each result contains the earliest remaining fixes.
export type ReadTrack = (from: number, through: number) => Promise<Fix[]>;

export function tracksReader(
  server: URL,
  request: typeof fetch = fetch,
): ReadTrack {
  return async (from, through) => {
    const fixes = new Map<number, Fix>();
    // Limit the size of each response, including for multi-day passages.
    for (let start = from; start <= through && fixes.size < 1000; ) {
      const end = Math.min(start + 3600000, through + 1);
      const url = new URL("/signalk/v1/api/self/track", server);
      url.search = new URLSearchParams({
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
        times: "true",
      }).toString();
      const response = await request(url, {
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok)
        throw new Error("Signal K Tracks returned HTTP " + response.status);
      const { type, coordinates, times, isSelf } = await response.json();
      if (
        type !== "MultiLineString" ||
        isSelf === false ||
        !Array.isArray(coordinates) ||
        !Array.isArray(times) ||
        coordinates.length !== times.length
      )
        throw new Error("Expected a timestamped own-vessel track");
      for (const [i, line] of coordinates.entries()) {
        if (
          !Array.isArray(line) ||
          !Array.isArray(times[i]) ||
          line.length !== times[i].length
        )
          throw new Error("Track timestamps do not match coordinates");
        for (const [j, point] of line.entries()) {
          const t = times[i][j];
          const ms = typeof t === "string" ? Date.parse(t) : NaN;
          if (!Number.isFinite(ms) || !Array.isArray(point))
            throw new Error("Invalid timestamped track point");
          const [lon, lat] = point;
          if (
            !Number.isFinite(lat) ||
            Math.abs(lat) > 90 ||
            !Number.isFinite(lon) ||
            Math.abs(lon) > 180
          )
            throw new Error("Invalid track coordinates");
          if (ms >= start && ms < end) fixes.set(ms, { t, lon, lat });
        }
      }
      start = end;
    }
    return [...fixes.entries()]
      .sort(([a], [b]) => a - b)
      .slice(0, 1000)
      .map(([, fix]) => fix);
  };
}
