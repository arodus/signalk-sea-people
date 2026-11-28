import { PassageQueue, type Owner, type Fix } from "./queue.mts";

import type { ReadTrack } from "./tracks.mts";

export interface Tracking {
  status(): Promise<{
    status: "idle" | "tracking";
    heldByThisKey: boolean;
    trackingSince: string | null;
  }>;
  start(): Promise<{ trackingSince: string | null }>;
  upload(fixes: Fix[]): Promise<{ accepted: number }>;
  save(): Promise<{ status: "idle" }>;
}

// One request that changes remote state per step. A single worker owns the queue.
export function replayWorker(
  queue: PassageQueue,
  owner: Owner,
  api: Tracking,
  readTrack: ReadTrack,
) {
  let running = false;
  return async function step() {
    if (running) throw new Error("Synchronization already running");
    running = true;
    try {
      const p = queue.next(owner);
      if (!p || p.arrival === null) return "waiting";
      if (p.phase === "review") return "review";
      const remote = await api.status();
      if (p.phase === "saving" || p.phase === "starting") {
        queue.transition(p, "review");
        return "review";
      }
      const through = p.arrival;
      const batch = () =>
        queue.legacyBatch(p) ??
        readTrack(p.cursor === null ? p.departure : p.cursor + 1, through);
      if (p.phase === "queued") {
        if (remote.status !== "idle") return "occupied";
        if ((await batch()).length < 2) {
          queue.transition(p, "review");
          return "review";
        }
        queue.transition(p, "starting");
        const started = await api.start();
        queue.transition(
          { ...p, phase: "starting" },
          started.trackingSince ? "uploading" : "review",
          started.trackingSince,
        );
        return "started";
      }
      if (
        remote.status !== "tracking" ||
        !remote.heldByThisKey ||
        remote.trackingSince !== p.since
      ) {
        queue.transition(p, "review");
        return "review";
      }
      const fixes = await batch();
      if (fixes.length) {
        const { accepted } = await api.upload(fixes);
        if (
          !Number.isInteger(accepted) ||
          accepted < 0 ||
          accepted > fixes.length
        )
          throw new Error("Invalid upload acknowledgment");
        queue.acknowledge(p, fixes[fixes.length - 1]);
        return "uploaded";
      }
      queue.transition(p, "saving");
      const result = await api.save();
      if (result.status !== "idle") throw new Error("Invalid save response");
      queue.saved({ ...p, phase: "saving" });
      return "saved";
    } finally {
      running = false;
    }
  };
}
