// Opt-in integration probe for a dedicated idle test account, with the app closed.
import { seaPeopleClient } from "../src/api.mts";
import { PassageQueue } from "../src/queue.mts";
import { replayWorker } from "../src/replay.mts";
import { existsSync } from "node:fs";

const token = process.env.SEAPEOPLE_TEST_API_KEY;
const expectedUser = process.env.SEAPEOPLE_TEST_USER_ID;
const path = process.argv[2];
if (!token || !expectedUser || !path)
  throw new Error("Supply the test account ID, test key and a queue file path");

const api = seaPeopleClient(token);
const owner = await api.me();
if (owner.user !== expectedUser) throw new Error("Unexpected test account");
const existing = existsSync(path);
const queue = new PassageQueue(path);
try {
  if (!existing) {
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    for (const hour of [8, 14]) {
      yesterday.setUTCHours(hour, 0, 0, 0);
      const times = [0, 60, 120].map((seconds) =>
        new Date(+yesterday + seconds * 1000).toISOString(),
      );
      const id = queue.begin(owner, times[0]);
      queue.finish(id, times[2]);
      console.log("Expected private trip:", times[0], "to", times[2]);
    }
  }
  const step = replayWorker(queue, owner, api, async (from, through) =>
    [0, 1, 2]
      .map((i) => ({
        t: new Date(through - (2 - i) * 60000).toISOString(),
        lat: 15 + (new Date(through).getUTCHours() === 14 ? 0.05 : 0),
        lon: -62 + i * 0.001,
        sog: 1.8,
        cog: 90,
      }))
      .filter((f) => Date.parse(f.t) >= from),
  );
  while (queue.next(owner)) {
    const result = await step();
    console.log(result);
    if (["waiting", "occupied", "review"].includes(result))
      throw new Error(
        "Replay paused. Inspect the test account and queue before continuing.",
      );
  }
} finally {
  queue.close();
}
