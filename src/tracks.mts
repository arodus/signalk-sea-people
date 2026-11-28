import { Temporal } from "@js-temporal/polyfill";
import type { Fix } from "./queue.mts";

// Both bounds are inclusive. Each result contains the earliest remaining fixes.
export type ReadTrack = (from: number, through: number) => Promise<Fix[]>;

const speedPath = "navigation.speedOverGround";
const coursePath = "navigation.courseOverGroundTrue";

type NativeQuery = {
  contexts: ["vessels.self"];
  from: Temporal.Instant;
  to: Temporal.Instant;
  times: true;
  simplify: false;
  properties: [typeof speedPath, typeof coursePath];
};

export type TracksServer = {
  getTrackApi?(
    id: string,
  ): Promise<{ getTracks(query: NativeQuery): Promise<unknown> }>;
  config?: { settings?: { port?: number; ssl?: boolean; sslport?: number } };
};

type SegmentData = {
  coordinates: unknown;
  times: unknown;
  speed?: unknown[][];
  course?: unknown[][];
};
type ReadWindow = (
  from: number,
  end: number,
  signal: AbortSignal,
) => Promise<SegmentData[]>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function alignedProperty(
  props: Record<string, unknown>,
  path: string,
  coordinates: unknown,
): unknown[][] | undefined {
  if (
    !Array.isArray(props.appliedProperties) ||
    !props.appliedProperties.includes(path) ||
    !record(props.values)
  )
    return;
  const values = props.values[path];
  if (
    Array.isArray(coordinates) &&
    Array.isArray(values) &&
    values.length === coordinates.length &&
    values.every(
      (line, i) =>
        Array.isArray(line) &&
        Array.isArray(coordinates[i]) &&
        line.length === coordinates[i].length,
    )
  )
    return values;
}

function readSegments(
  fixes: Map<number, Fix>,
  { coordinates, times, speed, course }: SegmentData,
  from: number,
  end: number,
) {
  if (
    !Array.isArray(coordinates) ||
    !Array.isArray(times) ||
    coordinates.length !== times.length
  ) {
    throw new Error("Expected a timestamped own-vessel track");
  }
  for (const [i, line] of coordinates.entries()) {
    const stamps = times[i];
    if (
      !Array.isArray(line) ||
      !Array.isArray(stamps) ||
      line.length !== stamps.length
    ) {
      throw new Error("Track timestamps do not match coordinates");
    }
    for (const [j, point] of line.entries()) {
      const t = stamps[j];
      const time = typeof t === "string" ? Date.parse(t) : NaN;
      if (!Number.isFinite(time) || !Array.isArray(point))
        throw new Error("Invalid timestamped track point");
      const [lon, lat] = point;
      if (
        !Number.isFinite(lat) ||
        Math.abs(lat) > 90 ||
        !Number.isFinite(lon) ||
        Math.abs(lon) > 180
      ) {
        throw new Error("Invalid track coordinates");
      }
      if (time < from || time >= end) continue;
      const fix: Fix = { t, lon, lat };
      const sog = speed?.[i][j];
      if (typeof sog === "number" && sog >= 0 && sog <= 100) fix.sog = sog;
      const radians = course?.[i][j];
      if (typeof radians === "number" && radians >= 0 && radians <= 2 * Math.PI)
        fix.cog = radians * (180 / Math.PI);
      fixes.set(time, fix);
    }
  }
}

function readPassage(window: ReadWindow, stop?: AbortSignal): ReadTrack {
  return async (from, through) => {
    const fixes = new Map<number, Fix>();
    // The recorder uses half-open time windows when 'to' is explicit.
    // A gap between recorded segments has no fixes to upload.
    for (let start = from; start <= through && fixes.size < 1000; ) {
      const end = Math.min(start + 3600000, through + 1);
      const timeout = AbortSignal.timeout(15000);
      const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
      signal.throwIfAborted();
      for (const segments of await window(start, end, signal)) {
        readSegments(fixes, segments, start, end);
      }
      start = end;
    }
    return [...fixes.entries()]
      .sort(([a], [b]) => a - b)
      .slice(0, 1000)
      .map(([, fix]) => fix);
  };
}

function legacyWindow(server: URL, request: typeof fetch): ReadWindow {
  return async (from, end, signal) => {
    const url = new URL("/signalk/v1/api/self/track", server);
    url.search = new URLSearchParams({
      from: new Date(from).toISOString(),
      to: new Date(end).toISOString(),
      times: "true",
    }).toString();
    const response = await request(url, { signal, redirect: "error" });
    if (!response.ok)
      throw new Error("Signal K Tracks returned HTTP " + response.status);
    const track = await response.json();
    if (
      !record(track) ||
      track.type !== "MultiLineString" ||
      track.isSelf === false
    ) {
      throw new Error("Expected a timestamped own-vessel track");
    }
    return [{ coordinates: track.coordinates, times: track.times }];
  };
}

export function tracksReader(
  server: URL,
  request: typeof fetch = fetch,
): ReadTrack {
  return readPassage(legacyWindow(server, request));
}

// The in-process provider API has no cancellation parameter. Stop waiting on
// shutdown or timeout, and retain a rejection handler for its eventual result.
function cancellable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    pending
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

export function signalKTracksReader(
  app: TracksServer,
  options: { signal?: AbortSignal; server?: URL; request?: typeof fetch } = {},
): ReadTrack {
  const settings = app.config?.settings;
  const port = settings?.ssl
    ? Number(process.env.SSLPORT) || settings.sslport || 3443
    : Number(process.env.PORT) || settings?.port || 3000;
  const server =
    options.server ??
    new URL((settings?.ssl ? "https" : "http") + "://127.0.0.1:" + port);
  const legacy = legacyWindow(server, options.request ?? fetch);
  return readPassage(async (from, end, signal) => {
    if (!app.getTrackApi) return legacy(from, end, signal);
    let provider;
    try {
      provider = await cancellable(app.getTrackApi("tracks"), signal);
    } catch (error) {
      signal.throwIfAborted();
      // Older versions of the Tracks plugin register only their v1 routes.
      if (
        error instanceof Error &&
        /provider 'tracks' not found|no track api provider configured/i.test(
          error.message,
        )
      ) {
        return legacy(from, end, signal);
      }
      throw error;
    }
    const collection = await cancellable(
      provider.getTracks({
        contexts: ["vessels.self"],
        from: Temporal.Instant.fromEpochMilliseconds(from),
        to: Temporal.Instant.fromEpochMilliseconds(end),
        times: true,
        simplify: false,
        properties: [speedPath, coursePath],
      }),
      signal,
    );
    if (
      !record(collection) ||
      collection.type !== "FeatureCollection" ||
      !Array.isArray(collection.features)
    ) {
      throw new Error("Unexpected Signal K Tracks response");
    }
    const result: SegmentData[] = [];
    for (const feature of collection.features) {
      if (
        !record(feature) ||
        feature.type !== "Feature" ||
        !record(feature.properties)
      )
        throw new Error("Invalid Signal K track feature");
      // The provider may include imported tracks associated with the self context.
      if (
        feature.properties.isSelf === false ||
        feature.properties.imported !== undefined
      )
        continue;
      if (feature.properties.isSelf !== true)
        throw new Error("Tracks did not identify the own-vessel recording");
      if (
        !record(feature.geometry) ||
        feature.geometry.type !== "MultiLineString"
      )
        throw new Error("Missing own-vessel track geometry");
      result.push({
        coordinates: feature.geometry.coordinates,
        times: feature.properties.coordTimes,
        speed: alignedProperty(
          feature.properties,
          speedPath,
          feature.geometry.coordinates,
        ),
        course: alignedProperty(
          feature.properties,
          coursePath,
          feature.geometry.coordinates,
        ),
      });
    }
    return result;
  }, options.signal);
}
