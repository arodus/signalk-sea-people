import { type Owner, type PassageAction, PassageQueue } from "./queue.mts";

export type TrackingMode = "automatic" | "continuous" | "manual";
export type FinishAction = PassageAction;

export function passageControls(
  queue: PassageQueue,
  owner: Owner,
  mode: TrackingMode,
) {
  function start(now: number) {
    if (mode === "automatic")
      throw new Error(
        "Start is controlled by navigation state in automatic mode",
      );
    return queue.beginControlled(owner, new Date(now).toISOString());
  }

  function finish(action: FinishAction, now: number, expectedId?: number) {
    if (mode === "automatic")
      throw new Error(
        "Finish is controlled by navigation state in automatic mode",
      );
    if (action !== "save" && action !== "discard")
      throw new Error("Choose save or discard");
    const latest = queue.latest(owner);
    if (!latest || (expectedId !== undefined && latest.id !== expectedId))
      throw new Error("No matching passage");
    if (latest.arrival !== null) {
      if (latest.action === action && queue.controlsPaused(owner))
        return latest.id;
      throw new Error("Passage is already closed");
    }
    queue.finishControlled(
      owner,
      latest.id,
      new Date(now).toISOString(),
      action,
    );
    return latest.id;
  }

  function tick(now: number) {
    if (mode === "automatic") return "Automatic passage detection";
    const latest = queue.latest(owner);
    if (latest?.phase === "review") return "Passage requires review";
    if (latest?.arrival === null) return "Recording passage boundaries";
    if (mode === "manual") return "Waiting for manual start";
    if (queue.controlsPaused(owner))
      return "Continuous tracking paused until explicit start";
    start(now);
    return "Recording passage boundaries";
  }

  return { start, finish, tick };
}
