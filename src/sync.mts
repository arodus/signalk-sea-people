import { diagnosticError, quietLogger, type Logger } from "./logging.mts";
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
  log: Logger = quietLogger,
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
  let lastOutcome = "";

  async function run() {
    let delay = 0;
    let pending: ReturnType<PassageQueue["next"]>;
    try {
      pending = queue.next(owner ?? local);
      log.debug(
        pending
          ? `Synchronization: passage=${pending.id}, phase=${pending.phase}, cursor=${pending.cursor ?? "none"}`
          : "Synchronization: no pending passage",
      );
      const remaining = queue.retryAt(local.key) - Date.now();
      if (remaining > 0) {
        delay = remaining;
        log.debug(
          `Rate-limit cooldown restored: retryAt=${Date.now() + remaining}`,
        );
        report(
          "SeaPeople rate limited (retry in " +
            Math.ceil(remaining / 1000) +
            "s)",
          true,
        );
        return;
      }
      if (!worker) {
        log.debug("Verifying SeaPeople account and key");
        const verified = await client.me();
        signal.throwIfAborted();
        if (queue.bindOwner(local.key, verified)) refreshBinding();
        owner = verified;
        log.debug("SeaPeople account and key verified");
        const remote = await client.status();
        signal.throwIfAborted();
        const api = {
          ...client,
          async start() {
            if (options.liveVisibility !== "preserve") {
              const current = await client.status();
              if (current.status !== "idle")
                throw new SeaPeopleError(409, "tracking_on_other_device");
              if (current.visibility !== options.liveVisibility) {
                log.debug(
                  `Changing live visibility to ${options.liveVisibility}`,
                );
                await client.setVisibility(options.liveVisibility);
                log.debug("Live visibility change acknowledged");
              }
            }
            return client.start();
          },
        };
        worker = replayWorker(queue, verified, api, readTrack, {
          signal,
          automatic: options.automatic,
          visibility: options.savedVisibility,
          log,
        });
        if (!queue.next(verified) && remote.status === "tracking") {
          log.debug(
            "SeaPeople has an existing tracking session; leaving it intact",
          );
          report("SeaPeople has an existing tracking session", false);
          return;
        }
      }
      pending = queue.next(owner ?? local);
      const result = await worker();
      signal.throwIfAborted();
      failures = 0;
      const outcome = `${pending?.id ?? "none"}:${result}`;
      if (outcome !== lastOutcome) {
        if (result === "review")
          log.error(
            `Passage ${pending?.id}: synchronization paused for review; see plugin status`,
          );
        else
          log.debug(
            `Synchronization result: passage=${pending?.id ?? "none"}, result=${result}`,
          );
        lastOutcome = outcome;
      }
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
      log.error(
        `Synchronization failed: passage=${pending?.id ?? "none"}, ${diagnosticError(error)}; retry on schedule after ${Math.ceil(delay / 1000)}s`,
      );
      lastOutcome = "failed";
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
    if (next) {
      log.debug(`Next synchronization: ${next.toISOString()}`);
      schedule(next.getTime() - now);
    } else {
      log.error("Synchronization schedule has no future run");
      report("Synchronization schedule has no future run", true);
    }
  }
  scheduleNext(0);
  return () => {
    controller.abort();
    clearTimeout(timer);
    return inFlight;
  };
}
