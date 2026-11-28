import assert from "node:assert/strict";
import test from "node:test";
import { SeaPeopleError, seaPeopleClient } from "../src/api.mts";

const token = "spk_" + "mock";
const first = "2026-11-27T10:00:00.000Z";
const idle = {
  status: "idle",
  trackingSince: null,
  heldByThisKey: false,
  pointCount: 0,
  lastPositionAt: null,
  visibility: "pinned",
};
const fix = { t: first, lat: 12.5, lon: -68, sog: 1.25, cog: 90 };

test("implements the documented routes and sends explicit save and discard bodies", async () => {
  const expected: [string, string, unknown, unknown][] = [
    [
      "me",
      "GET",
      undefined,
      {
        user: { id: "123", username: null, fullName: null },
        key: { id: "a-key", name: "plotter" },
      },
    ],
    ["tracking", "GET", undefined, idle],
    [
      "tracking/start",
      "POST",
      undefined,
      { status: "tracking", trackingSince: first },
    ],
    ["positions", "POST", { positions: [fix] }, { accepted: 0 }],
    [
      "tracking/stop",
      "POST",
      { action: "save", visibility: "private" },
      { status: "idle" },
    ],
    [
      "tracking/stop",
      "POST",
      { action: "save", visibility: "following" },
      { status: "idle" },
    ],
    ["tracking/stop", "POST", { action: "discard" }, { status: "idle" }],
    [
      "tracking/visibility",
      "POST",
      { visibility: "hidden" },
      { ...idle, visibility: "hidden" },
    ],
  ];
  const api = seaPeopleClient(token, {
    request: async (url, options) => {
      const [path, method, body, result] = expected.shift()!;
      assert.equal(url, "https://dashboard.seapeopleapp.com/api/v1/" + path);
      assert.equal(options?.method, method);
      assert.equal(options.redirect, "error");
      assert.ok(options.signal instanceof AbortSignal);
      const headers = new Headers(options.headers);
      assert.equal(headers.get("Authorization"), "Bearer " + token);
      assert.equal(
        headers.get("Content-Type"),
        body === undefined ? null : "application/json",
      );
      assert.deepEqual(
        options.body ? JSON.parse(String(options.body)) : undefined,
        body,
      );
      return Response.json(result);
    },
  });
  assert.deepEqual(await api.me(), { user: "123", key: "a-key" });
  assert.deepEqual(await api.status(), idle);
  assert.deepEqual(await api.start(), { trackingSince: first });
  assert.deepEqual(await api.upload([fix]), { accepted: 0 });
  assert.deepEqual(await api.save(), { status: "idle" });
  await api.save("following");
  await api.discard();
  assert.equal((await api.setVisibility("hidden")).visibility, "hidden");
  assert.equal(expected.length, 0);
});

test("maps authentication, ownership and rate-limit errors without exposing the response body", async () => {
  for (const [status, code] of [
    [401, "invalid_api_key"],
    [403, "account_suspended"],
    [403, "feature_unavailable"],
    [409, "not_enough_points"],
    [409, "tracking_on_other_device"],
    [409, "not_tracking"],
    [429, "rate_limited"],
    [500, "internal_error"],
    [502, token],
  ] as const) {
    const api = seaPeopleClient(token, {
      request: async () =>
        Response.json(
          { error: code, message: "Bearer " + token },
          { status, headers: status === 429 ? { "Retry-After": "17" } : {} },
        ),
    });
    await assert.rejects(api.save(), (error) => {
      assert.ok(error instanceof SeaPeopleError);
      assert.equal(error.status, status);
      assert.equal(error.code, status === 502 ? "request_failed" : code);
      assert.equal(error.retryAfterMs, status === 429 ? 17_000 : undefined);
      assert.ok(!error.message.includes(token));
      return true;
    });
  }
});

test("cancels without sending after shutdown; transport failures do not echo credentials", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const request: typeof fetch = async () => {
    calls++;
    throw new Error(token);
  };
  await assert.rejects(
    seaPeopleClient(token, { request, signal: controller.signal }).start(),
    { status: 0, code: "aborted" },
  );
  assert.equal(calls, 0);
  await assert.rejects(seaPeopleClient(token, { request }).save(), {
    message: "SeaPeople: network_error",
  });
  assert.equal(calls, 1);
});

test("timeouts abort the fetch and never retry a mutation", async () => {
  let calls = 0;
  const api = seaPeopleClient(token, {
    timeoutMs: 5,
    request: async (_, init) => {
      calls++;
      // Keep the event loop alive while the native timeout signal is pending.
      return new Promise<Response>((resolve, reject) => {
        const fallback = setTimeout(
          () => resolve(Response.json({ status: "idle" })),
          1000,
        );
        init!.signal!.addEventListener(
          "abort",
          () => {
            clearTimeout(fallback);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      });
    },
  });
  await assert.rejects(api.save(), { status: 0, code: "timeout" });
  assert.equal(calls, 1);
});

test("invalid input and malformed acknowledgements never count as success", async () => {
  let calls = 0;
  const api = seaPeopleClient(token, {
    request: async () => {
      calls++;
      return Response.json({ accepted: 2 });
    },
  });
  await assert.rejects(api.upload([]), /positions/);
  await assert.rejects(api.upload(Array(1001).fill(fix)), /positions/);
  await assert.rejects(api.upload([{ ...fix, lat: NaN }]), /position/);
  await assert.rejects(api.upload([{ ...fix, lon: -181 }]), /position/);
  await assert.rejects(api.upload([{ ...fix, sog: Infinity }]), /position/);
  await assert.rejects(api.upload([{ ...fix, cog: -1 }]), /position/);
  await assert.rejects(api.upload([{ ...fix, t: "yesterday" }]), /position/);
  assert.equal(calls, 0);
  for (const operation of [
    () => api.upload([fix]),
    () => api.me(),
    () => api.status(),
    () => api.start(),
    () => api.save(),
  ])
    await assert.rejects(operation(), {
      status: 200,
      code: "invalid_response",
    });
  assert.equal(calls, 5);
});
