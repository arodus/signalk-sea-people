import { diagnosticError, type Logger } from "./logging.mts";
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

type Server = TracksServer &
  Logger & {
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
function duration(
  title: string,
  description: string,
  seconds: number,
  minimum = 0,
) {
  return {
    title,
    description,
    type: "integer",
    default: seconds,
    minimum,
    maximum: 86400,
  };
}
function choice(title: string, description: string, values: string[]) {
  return {
    title,
    description,
    type: "string",
    enum: values,
    default: values[0],
  };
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
  const log: Logger = {
    debug: (message) => app.debug(message),
    error: (message) => app.error(message),
  };
  function configurationError(message: string) {
    log.error(message);
    app.setPluginError(message);
  }
  function stop() {
    if (cleanup) log.debug("Plugin stopping; remote session left intact");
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
        apiKey: {
          type: "string",
          title: "Personal SeaPeople API key",
          description:
            "Enter the key starting with spk_ from your SeaPeople account. API tracking must be enabled for the account. This key allows the plugin to upload positions and save trips.",
          writeOnly: true,
        },
        mode: choice(
          "How passages start and finish",
          "automatic: follow navigation.state to start when sailing or motoring and save after anchoring or mooring. continuous: keep one passage open until explicitly ended. manual: start and finish passages through the plugin's control API (see README).",
          ["automatic", "continuous", "manual"],
        ),
        savedVisibility: choice(
          "Who can see saved trips",
          "Visibility applied when the plugin saves a trip: private, following, or everyone. Private trips can be edited and shared later in SeaPeople. Live location sharing is configured separately below.",
          ["private", "following", "everyone"],
        ),
        liveVisibility: choice(
          "Live location sharing when a session starts",
          "preserve: keep your existing SeaPeople sharing setting. live: enable live location sharing. hidden: hide your live location. Applied when the plugin starts a new SeaPeople session; saved-trip visibility is separate.",
          ["preserve", "live", "hidden"],
        ),
        departureSeconds: duration(
          "Wait before confirming departure (seconds)",
          "Automatic mode only. Sailing or motoring must persist for this long before a passage starts. The passage includes the confirmation period. Default: 60 seconds (1 minute). Set to 0 for immediate confirmation.",
          defaults.departureSeconds,
        ),
        arrivalSeconds: duration(
          "Wait before confirming arrival (seconds)",
          "Automatic mode only. Anchored or moored must persist for this long before the passage ends. The trip is saved after its pending positions are uploaded. Default: 600 seconds (10 minutes). Set to 0 for immediate confirmation.",
          defaults.arrivalSeconds,
        ),
        stateMaxAgeSeconds: duration(
          "Ignore navigation state older than (seconds)",
          "Automatic mode only. If the latest navigation.state update is older than this, wait for fresh data and keep any open passage intact. Default: 900 seconds (15 minutes). This is not a GPS position age limit.",
          defaults.stateMaxAgeSeconds,
          1,
        ),
        uploadCron: {
          type: "string",
          title: "When to sync tracks to SeaPeople (cron schedule)",
          description:
            "Uses the Signal K server's local time. Default: */10 * * * * (every 10 minutes); */5 * * * * runs every 5 minutes. Use five fields: minute, hour, day of month, month, weekday; optionally add seconds first. Local recording continues between syncs.",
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
            log.error(`Control ${action} failed: ${diagnosticError(error)}`);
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
        return configurationError("Configure a valid SeaPeople API key");
      const options = { ...defaults };
      for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
        const value = config[key] ?? defaults[key];
        const minimum = key === "stateMaxAgeSeconds" ? 1 : 0;
        if (!Number.isInteger(value) || value < minimum || value > 86400)
          return configurationError("Invalid setting: " + key);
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
        return configurationError(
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
        return configurationError(
          "Invalid synchronization schedule: enter a five- or six-field cron expression",
        );
      }
      const directory = app.getDataDirPath();
      let queue: PassageQueue;
      try {
        mkdirSync(directory, { recursive: true });
        queue = new PassageQueue(join(directory, "passages.sqlite"));
      } catch (error) {
        log.error(`Database initialization failed: ${diagnosticError(error)}`);
        throw error;
      }
      log.debug(
        `Plugin starting: mode=${mode}, savedVisibility=${savedVisibility}, liveVisibility=${liveVisibility}`,
      );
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
        let lastRecording = "";
        let lastPassage = "";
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
          if (recording !== lastRecording) {
            log.debug(`Recording: ${recording}`);
            lastRecording = recording;
          }
          const p = queue.latest(owner);
          // Only log boundaries when they change, not every navigation update.
          const summary = p
            ? JSON.stringify({
                id: p.id,
                departure: p.departure,
                arrival: p.arrival,
                action: p.action,
              })
            : "none";
          if (summary !== lastPassage) {
            log.debug(`Local passage: ${summary}`);
            lastPassage = summary;
          }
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
            if (!localError)
              log.error(`Recording failed: ${diagnosticError(error)}`);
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
            log.debug(`Passage ${id}: review dismissed locally`);
            refresh();
            return id!;
          }
          const result =
            action === "start"
              ? controls.start(now)
              : controls.finish(action, now, id);
          log.debug(`Passage ${result}: control ${action} accepted locally`);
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
          log,
        );
      } catch (error) {
        log.error(`Plugin startup failed: ${diagnosticError(error)}`);
        stop();
        throw error;
      }
    },
    stop,
  };
}
