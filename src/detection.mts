import { type Owner, PassageQueue, type NavigationEvidence } from "./queue.mts";

export type StateSample = {
  value?: unknown;
  timestamp?: string;
  isMeta?: boolean;
};
export type DetectionOptions = {
  departureSeconds: number;
  arrivalSeconds: number;
  stateMaxAgeSeconds: number;
};

export function passageDetector(
  queue: PassageQueue,
  owner: Owner,
  options: DetectionOptions,
) {
  let evidence = queue.evidence(owner);
  let observed = false;

  const maxAge = options.stateMaxAgeSeconds * 1000;

  function observe(sample: StateSample | undefined, now: number) {
    if (sample?.isMeta) return;
    const timestamp = Date.parse(sample?.timestamp ?? "");
    if (!Number.isFinite(timestamp) || timestamp > now) {
      observed = false;
      return;
    }
    if (evidence && timestamp < evidence.timestamp) return;
    observed = now - timestamp <= maxAge;
    const value = sample?.value;
    const motion =
      value === "sailing" || value === "motoring"
        ? "underway"
        : value === "anchored" || value === "moored"
          ? "stopped"
          : "unknown";
    if (evidence?.timestamp === timestamp && evidence.motion === motion) return;
    const continued =
      evidence?.motion === motion && timestamp - evidence.timestamp <= maxAge;
    const next: NavigationEvidence = {
      motion,
      since: continued ? evidence!.since : timestamp,
      timestamp,
    };
    queue.remember(owner, next);
    evidence = next;
  }

  function tick(now: number) {
    let latest = queue.latest(owner);
    const active = latest?.arrival === null;
    if (
      !observed ||
      !evidence ||
      now < evidence.timestamp ||
      now - evidence.timestamp > maxAge ||
      evidence.motion === "unknown"
    )
      return active
        ? "Passage open; waiting for navigation state"
        : "Waiting for navigation state";
    const since = evidence.since;
    if (!active && queue.controlsPaused(owner)) {
      const parkedSince = Math.max(since, latest?.arrival ?? since);
      if (
        evidence.motion !== "stopped" ||
        now - parkedSince < options.arrivalSeconds * 1000
      )
        return "Tracking paused until a confirmed arrival";
      queue.resumeControls(owner);
    }
    if (
      !active &&
      evidence.motion === "underway" &&
      since > (latest?.arrival ?? -Infinity)
    ) {
      if (now - since < options.departureSeconds * 1000)
        return "Confirming departure";
      queue.begin(owner, new Date(since).toISOString());
      latest = queue.latest(owner);
    } else if (
      latest &&
      active &&
      evidence.motion === "stopped" &&
      since >= latest.departure
    ) {
      if (now - since < options.arrivalSeconds * 1000)
        return "Confirming arrival";
      queue.finish(latest.id, new Date(since).toISOString());
      latest.arrival = since;
    }
    return latest?.arrival === null
      ? "Recording passage boundaries"
      : "Waiting for departure";
  }

  return { observe, tick };
}
