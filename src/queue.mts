import { DatabaseSync } from "node:sqlite";

export type Owner = { user: string; key: string };
export type Fix = {
  t: string;
  lat: number;
  lon: number;
  sog?: number;
  cog?: number;
};
export type Passage = {
  id: number;
  departure: number;
  phase: "queued" | "starting" | "uploading" | "saving" | "saved" | "review";
  since: string | null;
  cursor: number | null;
};

function millis(time: string) {
  const value = Date.parse(time);
  if (!Number.isFinite(value)) throw new Error("Invalid timestamp");
  return value;
}

export class PassageQueue {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS passages (
        id INTEGER PRIMARY KEY, user TEXT NOT NULL, key TEXT NOT NULL,
        departure INTEGER NOT NULL, arrival INTEGER, phase TEXT NOT NULL DEFAULT 'queued',
        since TEXT, cursor INTEGER
      );
    `);
  }
  begin(owner: Owner, departure: string) {
    return Number(
      this.db
        .prepare("INSERT INTO passages(user,key,departure) VALUES(?,?,?)")
        .run(owner.user, owner.key, millis(departure)).lastInsertRowid,
    );
  }
  finish(id: number, arrival: string) {
    const time = millis(arrival);
    const result = this.db
      .prepare(
        `UPDATE passages SET arrival=? WHERE id=? AND arrival IS NULL
      AND departure<=?`,
      )
      .run(time, id, time);
    if (!result.changes) throw new Error("Invalid passage end");
  }
  next(owner: Owner) {
    return this.db
      .prepare(
        "SELECT * FROM passages WHERE user=? AND key=? AND phase!='saved' ORDER BY departure,id LIMIT 1",
      )
      .get(owner.user, owner.key) as
      | (Passage & { arrival: number | null })
      | undefined;
  }
  // Earlier development databases may still contain pending locally recorded passages.
  legacyBatch(p: Passage) {
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name='fixes'",
        )
        .get() ||
      !this.db.prepare("SELECT 1 FROM fixes WHERE passage=? LIMIT 1").get(p.id)
    )
      return undefined;
    return this.db
      .prepare(
        "SELECT payload FROM fixes WHERE passage=? AND (? IS NULL OR time>?) ORDER BY time LIMIT 1000",
      )
      .all(p.id, p.cursor, p.cursor)
      .map((row) => JSON.parse(String(row.payload)) as Fix);
  }
  transition(p: Passage, phase: Passage["phase"], since = p.since) {
    const result = this.db
      .prepare("UPDATE passages SET phase=?,since=? WHERE id=? AND phase=?")
      .run(phase, since, p.id, p.phase);
    if (!result.changes)
      throw new Error("Passage changed during synchronization");
  }
  acknowledge(p: Passage, last: Fix) {
    this.db
      .prepare("UPDATE passages SET cursor=? WHERE id=? AND phase='uploading'")
      .run(millis(last.t), p.id);
  }
  saved(p: Passage) {
    this.db.exec("BEGIN");
    try {
      this.transition(p, "saved");
      if (
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='fixes'",
          )
          .get()
      )
        this.db.prepare("DELETE FROM fixes WHERE passage=?").run(p.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.db.close();
  }
}
