import type { Cron } from "croner";
import {
  seaPeopleClient,
  SeaPeopleError,
  type SavedVisibility,
  type LiveVisibility,
} from "./api.mts";
import type { PassageQueue, Owner } from "./queue.mts";
import type { ReadTrack } from "./tracks.mts";
import { replayWorker } from "./replay.mts";

export type SyncOptions = {
  savedVisibility: SavedVisibility;
  liveVisibility: LiveVisibility | "preserve";
  automatic: boolean;
};
export function synchronize(
  queue: PassageQueue,
  local: Owner,
  token: string,
  readTrack: ReadTrack,
  options: SyncOptions,
  cron: Cron,
  controller: AbortController,
  report: (message: string, error: boolean) => void,
  refreshBinding: () => void,
  request?: typeof fetch,
) {
  const { signal } = controller;
  const client = seaPeopleClient(token, {
    request,
    signal,
    savedVisibility: options.savedVisibility,
  });
  let owner: Owner | undefined;
  let worker: ReturnType<typeof replayWorker> | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let inFlight: Promise<void> | undefined;
  let failures = 0;

  async function run() {
    let delay = 0;
    try {
      const remaining = queue.retryAt(local.key) - Date.now();
      if (remaining > 0) {
        delay = remaining;
        report(
          "SeaPeople rate limited (retry in " +
            Math.ceil(remaining / 1000) +
            "s)",
          true,
        );
        return;
      }
      if (!worker) {
        const verified = await client.me();
        signal.throwIfAborted();
        if (queue.bindOwner(local.key, verified)) refreshBinding();
        owner = verified;
        const remote = await client.status();
        signal.throwIfAborted();
        const api = {
          ...client,
          async start() {
            if (options.liveVisibility !== "preserve") {
              const current = await client.status();
              if (current.status !== "idle")
                throw new SeaPeopleError(409, "tracking_on_other_device");
              if (current.visibility !== options.liveVisibility)
                await client.setVisibility(options.liveVisibility);
            }
            return client.start();
          },
        };
        worker = replayWorker(queue, verified, api, readTrack, {
          signal,
          automatic: options.automatic,
          visibility: options.savedVisibility,
        });
        if (!queue.next(verified) && remote.status === "tracking") {
          report("SeaPeople has an existing tracking session", false);
          return;
        }
      }
      const result = await worker();
      signal.throwIfAborted();
      failures = 0;
      if (result === "review") {
        const passage = queue.next(owner!);
        report(
          "Review passage " +
            passage?.id +
            (passage?.reviewReason ? ": " + passage.reviewReason : ""),
          true,
        );
      } else if (result === "occupied") {
        report("Waiting for the active SeaPeople session to end", false);
      } else {
        report(
          result === "waiting" ? "SeaPeople ready" : "SeaPeople: " + result,
          false,
        );
      }
    } catch (error) {
      if (signal.aborted) return;
      const retryAfter =
        error instanceof SeaPeopleError ? (error.retryAfterMs ?? 0) : 0;
      delay = Math.max(
        Math.min(900_000, 1000 * 2 ** Math.min(failures++, 10)),
        retryAfter,
      );
      if (error instanceof SeaPeopleError && error.status === 429) {
        queue.deferRequests(
          local.key,
          Math.min(Number.MAX_SAFE_INTEGER, Date.now() + delay),
        );
      }
      // Do not echo transport error bodies, server URLs or credentials.
      const message =
        error instanceof Error ? error.message : "Synchronization failed";
      report(
        message + " (retry on schedule after " + Math.ceil(delay / 1000) + "s)",
        true,
      );
    } finally {
      if (!signal.aborted) scheduleNext(delay);
    }
  }
  function schedule(ms: number) {
    // Node timers overflow above ~24 days. Split very long Retry-After windows.
    const maximum = 2_147_483_647;
    timer = setTimeout(
      () => {
        if (signal.aborted) return;
        if (ms > maximum) schedule(ms - maximum);
        else inFlight = run();
      },
      Math.min(ms, maximum),
    );
  }
  function scheduleNext(minimumDelay: number) {
    const now = Date.now();
    // Include a tick exactly at the end of a retry cooldown.
    const next = cron.nextRun(new Date(now + Math.max(0, minimumDelay - 1)));
    if (next) schedule(next.getTime() - now);
    else report("Synchronization schedule has no future run", true);
  }
  scheduleNext(0);
  return () => {
    controller.abort();
    clearTimeout(timer);
    return inFlight;
  };
}
