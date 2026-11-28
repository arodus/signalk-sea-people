import { PassageQueue, type Owner, type Fix } from "./queue.mts";
import type { ReadTrack } from "./tracks.mts";

type Visibility = "private" | "following" | "everyone";
export interface Tracking {
  status(): Promise<{
    status: "idle" | "tracking";
    heldByThisKey: boolean;
    trackingSince: string | null;
  }>;
  start(): Promise<{ trackingSince: string | null }>;
  upload(fixes: Fix[]): Promise<{ accepted: number }>;
  save(visibility?: Visibility): Promise<{ status: "idle" }>;
  discard?(): Promise<{ status: "idle" }>;
}

type ReplayOptions = {
  visibility?: Visibility;
  automatic?: boolean;
  now?: () => number;
  liveThrough?: () => number;
  signal?: AbortSignal;
};

function httpStatus(error: unknown) {
  if (
    error &&
    typeof error === "object" &&
    "status" in error &&
    typeof error.status === "number"
  )
    return error.status;
}
function errorCode(error: unknown) {
  if (error && typeof error === "object" && "code" in error) return error.code;
}

// A step makes at most one request that mutates SeaPeople. Only a response
// acknowledging that request advances its durable cursor or completes the trip.
export function replayWorker(
  queue: PassageQueue,
  owner: Owner,
  api: Tracking,
  readTrack: ReadTrack,
  options: ReplayOptions = {},
) {
  const now = options.now ?? Date.now;
  let running = false;

  return async function step() {
    if (running) throw new Error("Synchronization already running");
    running = true;
    try {
      options.signal?.throwIfAborted();
      const p = queue.next(owner);
      if (!p) return "waiting";
      if (p.phase === "review") return "review";
      const review = (reason: string) => {
        queue.review(p, reason);
        return "review" as const;
      };
      // A manual discard or confirmed arrival can occur while Tracks or SeaPeople
      // is responding. Re-evaluate it on the next step before sending anything.
      const stillCurrent = () => {
        options.signal?.throwIfAborted();
        const latest = queue.next(owner);
        return (
          latest?.id === p.id &&
          latest.phase === p.phase &&
          latest.action === p.action &&
          latest.arrival === p.arrival &&
          latest.cursor === p.cursor &&
          latest.since === p.since
        );
      };

      const discard = p.arrival !== null && p.action === "discard";
      if (p.phase === "queued" && discard) {
        queue.discarded(p);
        return "discarded";
      }

      const through = () => {
        if (p.arrival !== null) return p.arrival;
        let end = Math.min(now(), options.liveThrough?.() ?? Infinity);
        if (options.automatic) {
          const evidence = queue.evidence(owner);
          if (evidence?.motion === "stopped" && evidence.since >= p.departure)
            end = Math.min(end, evidence.since);
        }
        return end;
      };
      const from = p.cursor === null ? p.departure : p.cursor + 1;
      let fixes: Fix[] = [];
      if (!discard && (p.phase === "queued" || p.phase === "uploading")) {
        const end = through();
        if (end >= from)
          fixes = queue.legacyBatch(p) ?? (await readTrack(from, end));
        if (!stillCurrent()) return "waiting";
      }
      const remote = await api.status();
      if (!stillCurrent()) return "waiting";

      // The app can end an API-owned trip. "idle" alone cannot establish that
      // an interrupted save created a logbook entry; the API has no trip lookup.
      if (
        p.phase === "starting" ||
        p.phase === "saving" ||
        p.phase === "discarding"
      )
        return review(
          `Unconfirmed ${p.phase} operation. SeaPeople is ${remote.status}. Check the trip in the app.`,
        );

      // Clamp once more after both reads. A backdated arrival candidate may have
      // appeared while we were waiting, before the local passage has closed.
      const end = through();
      fixes = fixes.filter(
        (f) => Date.parse(f.t) >= from && Date.parse(f.t) <= end,
      );
      if (p.phase === "queued") {
        if (remote.status !== "idle") return "occupied";
        if (p.arrival !== null && fixes.length < 2)
          return review(
            "Fewer than two recorded positions are available for this passage.",
          );
        if (!fixes.length) return "waiting";
        queue.transition(p, "starting");
        let started;
        try {
          started = await api.start();
        } catch (error) {
          options.signal?.throwIfAborted();
          const status = httpStatus(error);
          // A documented client rejection leaves the remote track untouched.
          if (
            status !== undefined &&
            [400, 401, 403, 405, 409, 429].includes(status)
          ) {
            queue.transition({ ...p, phase: "starting" }, "queued");
            if (errorCode(error) === "tracking_on_other_device")
              return "occupied";
          }
          throw error;
        }
        options.signal?.throwIfAborted();
        const starting = { ...p, phase: "starting" as const };
        if (
          !started.trackingSince ||
          !Number.isFinite(Date.parse(started.trackingSince))
        ) {
          queue.review(
            starting,
            "SeaPeople started tracking without a usable session timestamp.",
          );
          return "review";
        }
        queue.transition(starting, "uploading", started.trackingSince);
        return "started";
      }
      if (
        remote.status !== "tracking" ||
        !remote.heldByThisKey ||
        !p.since ||
        remote.trackingSince !== p.since
      )
        return review(
          "The linked SeaPeople session ended or changed ownership. Check for completion in the app.",
        );
      // A state producer can report arrival effective before the last upload.
      // That tail already exists remotely. Save it and send no later fixes.
      if (!discard && fixes.length) {
        let result;
        try {
          result = await api.upload(fixes);
        } catch (error) {
          options.signal?.throwIfAborted();
          if (httpStatus(error) === 409)
            return review(
              "SeaPeople no longer accepts positions for the linked session.",
            );
          throw error;
        }
        options.signal?.throwIfAborted();
        if (
          !Number.isInteger(result.accepted) ||
          result.accepted < 0 ||
          result.accepted > fixes.length
        )
          throw new Error("Invalid upload acknowledgment");
        queue.acknowledge(p, fixes[fixes.length - 1]);
        return "uploaded";
      }
      if (p.arrival === null) return "waiting";
      if (discard && !api.discard)
        throw new Error("SeaPeople discard is unavailable");

      const phase = discard ? "discarding" : "saving";
      queue.transition(p, phase);
      const closing = { ...p, phase } as const;
      try {
        const result = discard
          ? await api.discard!()
          : await api.save(options.visibility);
        if (result.status !== "idle") throw new Error("Invalid stop response");
      } catch (error) {
        options.signal?.throwIfAborted();
        const status = httpStatus(error);
        if (status === 409) {
          queue.review(
            closing,
            errorCode(error) === "not_enough_points"
              ? "SeaPeople retained fewer than two points. The session is still tracking."
              : "The linked SeaPeople session changed before it could be stopped.",
          );
          return "review";
        }
        if (status !== undefined && [400, 401, 403, 405, 429].includes(status))
          queue.transition(closing, "uploading");
        throw error;
      }
      options.signal?.throwIfAborted();
      if (discard) {
        queue.discarded(closing);
        return "discarded";
      }
      queue.saved(closing);
      return "saved";
    } finally {
      running = false;
    }
  };
}
