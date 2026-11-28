import type { Fix, Owner } from "./queue.mts";

export type SavedVisibility = "private" | "following" | "everyone";
export type LiveVisibility = "live" | "hidden";

export class SeaPeopleError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs?: number;
  constructor(status: number, code: string, retryAfterMs?: number) {
    super(status ? `SeaPeople HTTP ${status}: ${code}` : `SeaPeople: ${code}`);
    this.name = "SeaPeopleError";
    this.status = status;
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

type Options = {
  request?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  savedVisibility?: SavedVisibility;
};

const documentedErrors = new Set([
  "invalid_api_key",
  "feature_unavailable",
  "account_suspended",
  "rate_limited",
  "tracking_on_other_device",
  "not_tracking",
  "not_enough_points",
  "invalid_body",
  "internal_error",
  "method_not_allowed",
]);

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function timestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(
      value,
    ) &&
    Number.isFinite(Date.parse(value))
  );
}

function bounded(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

function statusResponse(value: Record<string, unknown>) {
  const {
    status,
    trackingSince,
    heldByThisKey,
    pointCount,
    lastPositionAt,
    visibility,
  } = value;
  if (
    (status !== "tracking" && status !== "idle") ||
    (trackingSince !== null && !timestamp(trackingSince)) ||
    typeof heldByThisKey !== "boolean" ||
    typeof pointCount !== "number" ||
    !Number.isSafeInteger(pointCount) ||
    pointCount < 0 ||
    (lastPositionAt !== null && !timestamp(lastPositionAt)) ||
    (visibility !== "live" &&
      visibility !== "hidden" &&
      visibility !== "pinned")
  ) {
    throw new SeaPeopleError(200, "invalid_response");
  }
  return {
    status,
    trackingSince,
    heldByThisKey,
    pointCount,
    lastPositionAt,
    visibility,
  } as const;
}

export function seaPeopleClient(token: string, options: Options = {}) {
  if (!/^spk_\S+$/.test(token))
    throw new Error("Invalid SeaPeople API key format");
  const request = options.request ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;

  async function call(path: string, method = "GET", body?: unknown) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([timeout, options.signal])
      : timeout;
    let response: Response;
    try {
      signal.throwIfAborted();
      response = await request(
        "https://dashboard.seapeopleapp.com/api/v1/" + path,
        {
          method,
          signal,
          redirect: "error",
          headers: {
            Authorization: "Bearer " + token,
            Accept: "application/json",
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
      );
    } catch {
      throw new SeaPeopleError(
        0,
        options.signal?.aborted
          ? "aborted"
          : timeout.aborted
            ? "timeout"
            : "network_error",
      );
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      // Only forward documented error codes. Bodies can come from a proxy.
      const code =
        object(json) &&
        typeof json.error === "string" &&
        documentedErrors.has(json.error)
          ? json.error
          : "request_failed";
      const retry = response.headers.get("Retry-After");
      const delay =
        retry !== null && /^\d+$/.test(retry) ? Number(retry) * 1000 : NaN;
      throw new SeaPeopleError(
        response.status,
        code,
        Number.isSafeInteger(delay) ? delay : undefined,
      );
    }
    if (signal.aborted)
      throw new SeaPeopleError(0, timeout.aborted ? "timeout" : "aborted");
    if (response.status !== 200 || !object(json))
      throw new SeaPeopleError(response.status, "invalid_response");
    return json;
  }

  async function stop(
    body:
      | { action: "save"; visibility: SavedVisibility }
      | { action: "discard" },
  ) {
    const result = await call("tracking/stop", "POST", body);
    if (result.status !== "idle")
      throw new SeaPeopleError(200, "invalid_response");
    return { status: "idle" } as const;
  }

  return {
    async me(): Promise<Owner> {
      const { user, key } = await call("me");
      if (
        !object(user) ||
        typeof user.id !== "string" ||
        !user.id.trim() ||
        !object(key) ||
        typeof key.id !== "string" ||
        !key.id.trim()
      )
        throw new SeaPeopleError(200, "invalid_response");
      return { user: user.id, key: key.id };
    },
    async status() {
      return statusResponse(await call("tracking"));
    },
    async start() {
      const { status, trackingSince } = await call("tracking/start", "POST");
      if (
        status !== "tracking" ||
        (trackingSince !== null && !timestamp(trackingSince))
      )
        throw new SeaPeopleError(200, "invalid_response");
      return { trackingSince };
    },
    async upload(fixes: Fix[]) {
      if (!Array.isArray(fixes) || fixes.length < 1 || fixes.length > 1000)
        throw new Error("Expected 1–1000 SeaPeople positions");
      const positions = fixes.map(({ t, lat, lon, sog, cog }) => {
        if (
          !timestamp(t) ||
          !bounded(lat, -90, 90) ||
          !bounded(lon, -180, 180) ||
          (sog !== undefined && !bounded(sog, 0, 100)) ||
          (cog !== undefined && !bounded(cog, 0, 360))
        ) {
          throw new Error("Invalid SeaPeople position");
        }
        return { t, lat, lon, sog, cog };
      });
      const { accepted } = await call("positions", "POST", { positions });
      if (!bounded(accepted, 0, fixes.length) || !Number.isInteger(accepted))
        throw new SeaPeopleError(200, "invalid_response");
      return { accepted };
    },
    async save(
      visibility: SavedVisibility = options.savedVisibility ?? "private",
    ) {
      if (!["private", "following", "everyone"].includes(visibility))
        throw new Error("Invalid saved-trip visibility");
      return stop({ action: "save", visibility });
    },
    discard() {
      return stop({ action: "discard" });
    },
    async setVisibility(visibility: LiveVisibility) {
      if (visibility !== "hidden" && visibility !== "live")
        throw new Error("Invalid live location visibility");
      return statusResponse(
        await call("tracking/visibility", "POST", { visibility }),
      );
    },
  };
}
