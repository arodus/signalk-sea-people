import { Cron } from "croner";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  passageDetector,
  type DetectionOptions,
  type StateSample,
} from "./detection.mts";
import { passageControls, type TrackingMode } from "./modes.mts";
import { PassageQueue } from "./queue.mts";
import {
  signalKTracksReader,
  type ReadTrack,
  type TracksServer,
} from "./tracks.mts";
import { synchronize, type SyncOptions } from "./sync.mts";

type Server = TracksServer & {
  getDataDirPath(): string;
  getSelfPath(path: string): StateSample | undefined;
  streambundle: {
    getSelfBus(path: string): {
      onValue(fn: (sample: StateSample) => void): () => void;
    };
  };
  setPluginStatus(message: string): void;
  setPluginError(message: string): void;
};
type Config = Partial<DetectionOptions & Omit<SyncOptions, "automatic">> & {
  uploadCron?: string;
  apiKey?: string;
  mode?: TrackingMode;
};
type Command = "start" | "save" | "discard" | "dismiss";
type Response = { status(code: number): Response; json(value: unknown): void };
type Handler = (req: { body?: { passageId?: unknown } }, res: Response) => void;
type Router = {
  get(path: string, handler: Handler): void;
  post(path: string, handler: Handler): void;
};

const defaults = {
  departureSeconds: 60,
  arrivalSeconds: 600,
  stateMaxAgeSeconds: 900,
};
const defaultUploadCron = "*/10 * * * *";
function duration(title: string, seconds: number, minimum = 0) {
  return { title, type: "integer", default: seconds, minimum, maximum: 86400 };
}
function choice(title: string, values: string[]) {
  return { title, type: "string", enum: values, default: values[0] };
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Operation failed";
}
function passageSummary(p: ReturnType<PassageQueue["next"]>) {
  if (!p) return null;
  const { id, departure, arrival, phase, action, cursor, reviewReason } = p;
  return { id, departure, arrival, phase, action, cursor, reviewReason };
}

export default function plugin(
  app: Server,
  dependencies: { request?: typeof fetch; readTrack?: ReadTrack } = {},
) {
  let cleanup: (() => void) | undefined;
  let status: (() => unknown) | undefined;
  let command: ((action: Command, id?: number) => number) | undefined;
  function stop() {
    status = undefined;
    command = undefined;
    cleanup?.();
    cleanup = undefined;
  }
  return {
    id: "signalk-sea-people",
    name: "Signal K SeaPeople",
    description:
      "Record sailing passages and sync their tracks to the SeaPeople logbook.",
    uiSchema: {
      apiKey: { "ui:widget": "password" },
      mode: { "ui:widget": "select" },
      savedVisibility: { "ui:widget": "select" },
      liveVisibility: { "ui:widget": "select" },
    },
    schema: {
      type: "object",
      required: ["apiKey"],
      properties: {
        apiKey: { type: "string", title: "SeaPeople API key", writeOnly: true },
        mode: choice("Tracking mode", ["automatic", "continuous", "manual"]),
        savedVisibility: choice("Saved trip visibility", [
          "private",
          "following",
          "everyone",
        ]),
        liveVisibility: choice("Live location visibility at departure", [
          "preserve",
          "live",
          "hidden",
        ]),
        departureSeconds: duration(
          "Departure confirmation (seconds)",
          defaults.departureSeconds,
        ),
        arrivalSeconds: duration(
          "Arrival confirmation (seconds)",
          defaults.arrivalSeconds,
        ),
        stateMaxAgeSeconds: duration(
          "Maximum navigation state age (seconds)",
          defaults.stateMaxAgeSeconds,
          1,
        ),
        uploadCron: {
          type: "string",
          title: "Synchronization schedule (cron)",
          description: "Server local time. The default runs every 10 minutes.",
          default: defaultUploadCron,
        },
      },
    },
    registerWithRouter(router: Router) {
      // Direct plugin routes use Signal K's default administrative access.
      router.get("/status", (_req, res) =>
        res
          .status(status ? 200 : 503)
          .json(status?.() ?? { error: "Plugin is stopped" }),
      );
      for (const action of ["start", "save", "discard", "dismiss"] as const) {
        router.post("/" + action, (req, res) => {
          if (!command)
            return res.status(409).json({ error: "Plugin is stopped" });
          const id = req.body?.passageId;
          if (
            action !== "start" &&
            (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1)
          )
            return res
              .status(400)
              .json({ error: "Supply a positive integer passageId" });
          try {
            res.status(200).json({
              passageId: command(
                action,
                typeof id === "number" ? id : undefined,
              ),
            });
          } catch (error) {
            res.status(409).json({ error: errorMessage(error) });
          }
        });
      }
    },
    start(config: Config = {}) {
      stop();
      const token =
        typeof config.apiKey === "string" ? config.apiKey.trim() : "";
      if (!/^spk_\S+$/.test(token))
        return app.setPluginError("Configure a valid SeaPeople API key");
      const options = { ...defaults };
      for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
        const value = config[key] ?? defaults[key];
        const minimum = key === "stateMaxAgeSeconds" ? 1 : 0;
        if (!Number.isInteger(value) || value < minimum || value > 86400)
          return app.setPluginError("Invalid setting: " + key);
        options[key] = value;
      }
      const mode = config.mode ?? "automatic";
      const savedVisibility = config.savedVisibility ?? "private";
      const liveVisibility = config.liveVisibility ?? "preserve";
      if (
        !["automatic", "manual", "continuous"].includes(mode) ||
        !["private", "following", "everyone"].includes(savedVisibility) ||
        !["preserve", "live", "hidden"].includes(liveVisibility)
      )
        return app.setPluginError(
          "Invalid tracking mode or visibility setting",
        );
      const uploadCron = config.uploadCron ?? defaultUploadCron;
      let schedule: Cron;
      try {
        if (
          typeof uploadCron !== "string" ||
          ![5, 6].includes(uploadCron.trim().split(/\s+/).length)
        )
          throw new Error();
        schedule = new Cron(uploadCron.trim(), { paused: true });
        if (!schedule.nextRun()) throw new Error();
      } catch {
        return app.setPluginError(
          "Invalid synchronization schedule: enter a five- or six-field cron expression",
        );
      }
      const directory = app.getDataDirPath();
      mkdirSync(directory, { recursive: true });
      const queue = new PassageQueue(join(directory, "passages.sqlite"));
      const owner = {
        user: "",
        key: createHash("sha256").update(token).digest("hex"),
      };
      const controller = new AbortController();
      let unsubscribe: (() => void) | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      let stopSync: (() => Promise<void> | undefined) | undefined;
      cleanup = () => {
        clearInterval(timer);
        unsubscribe?.();
        controller.abort();
        const pending = stopSync?.();
        if (pending)
          void pending.then(
            () => queue.close(),
            () => queue.close(),
          );
        else queue.close();
      };
      try {
        const controls = passageControls(queue, owner, mode);
        let detector = passageDetector(queue, owner, options);
        let recording = "";
        let sync = "";
        let syncError = false;
        let localError = false;
        let lastReport = "";
        const publish = () => {
          const message = [recording, sync].filter(Boolean).join(" · ");
          const isError = syncError || localError;
          const key = String(isError) + message;
          if (key === lastReport) return;
          lastReport = key;
          if (isError) app.setPluginError(message);
          else app.setPluginStatus(message);
        };
        const tick = () => {
          recording =
            mode === "automatic"
              ? detector.tick(Date.now())
              : controls.tick(Date.now());
          localError = false;
          publish();
        };
        const observe = (sample?: StateSample) => {
          detector.observe(sample, Date.now());
          tick();
        };
        const refresh = () => {
          detector = passageDetector(queue, owner, options);
          if (mode === "automatic")
            observe(app.getSelfPath("navigation.state"));
          else tick();
        };
        const safely = (fn: () => void) => {
          try {
            fn();
          } catch (error) {
            recording = errorMessage(error);
            localError = true;
            publish();
          }
        };
        refresh();
        if (mode === "automatic")
          unsubscribe = app.streambundle
            .getSelfBus("navigation.state")
            .onValue((s) => safely(() => observe(s)));
        timer = setInterval(() => safely(tick), 1000);
        status = () => ({
          recording,
          sync,
          latest: passageSummary(queue.latest(owner)),
          pending: passageSummary(queue.next(owner)),
        });
        command = (action, id) => {
          const now = Date.now();
          if (action === "dismiss") {
            queue.dismissReviewed(owner, id!, new Date(now).toISOString());
            refresh();
            return id!;
          }
          const result =
            action === "start"
              ? controls.start(now)
              : controls.finish(action, now, id);
          tick();
          return result;
        };
        const readTrack =
          dependencies.readTrack ??
          signalKTracksReader(app, { signal: controller.signal });
        stopSync = synchronize(
          queue,
          owner,
          token,
          readTrack,
          {
            ...options,
            automatic: mode === "automatic",
            liveVisibility,
            savedVisibility,
          },
          schedule,
          controller,
          (message, error) => {
            sync = message;
            syncError = error;
            publish();
          },
          refresh,
          dependencies.request,
        );
      } catch (error) {
        stop();
        throw error;
      }
    },
    stop,
  };
}
