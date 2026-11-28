import { DatabaseSync } from "node:sqlite";

export type Owner = { user: string; key: string };
export type PassageAction = "save" | "discard";
export type NavigationEvidence = {
  motion: "underway" | "stopped" | "unknown";
  since: number;
  timestamp: number;
};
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
  phase:
    | "queued"
    | "starting"
    | "uploading"
    | "saving"
    | "saved"
    | "discarding"
    | "discarded"
    | "dismissed"
    | "review";
  since: string | null;
  cursor: number | null;
};

type PassageRow = Passage & {
  arrival: number | null;
  action: PassageAction;
  reviewReason: string | null;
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
      CREATE TABLE IF NOT EXISTS credential_bindings (
        fingerprint TEXT PRIMARY KEY, user TEXT NOT NULL, key TEXT NOT NULL, UNIQUE(user,key)
      );
      CREATE TABLE IF NOT EXISTS rate_limits (
        fingerprint TEXT PRIMARY KEY, retry_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS paused_controls (
        user TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(user,key)
      );
      CREATE TABLE IF NOT EXISTS navigation_evidence (
        user TEXT NOT NULL, key TEXT NOT NULL, motion TEXT NOT NULL,
        since INTEGER NOT NULL, timestamp INTEGER NOT NULL, PRIMARY KEY(user,key)
      );
      CREATE TABLE IF NOT EXISTS passages (
        id INTEGER PRIMARY KEY, user TEXT NOT NULL, key TEXT NOT NULL,
        departure INTEGER NOT NULL, arrival INTEGER, phase TEXT NOT NULL DEFAULT 'queued',
        since TEXT, cursor INTEGER, action TEXT NOT NULL DEFAULT 'save', reviewReason TEXT
      );
      CREATE INDEX IF NOT EXISTS passages_by_owner ON passages(user,key,departure,id);
    `);
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM pragma_table_info('passages') WHERE name='action'",
        )
        .get()
    ) {
      this.db.exec(
        "ALTER TABLE passages ADD COLUMN action TEXT NOT NULL DEFAULT 'save'",
      );
    }
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM pragma_table_info('passages') WHERE name='reviewReason'",
        )
        .get()
    ) {
      this.db.exec("ALTER TABLE passages ADD COLUMN reviewReason TEXT");
    }
  }
  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private resolve(owner: Owner): Owner {
    if (owner.user) return owner;
    return (
      (this.db
        .prepare("SELECT user,key FROM credential_bindings WHERE fingerprint=?")
        .get(owner.key) as Owner | undefined) ?? owner
    );
  }
  retryAt(fingerprint: string) {
    const row = this.db
      .prepare("SELECT retry_at FROM rate_limits WHERE fingerprint=?")
      .get(fingerprint);
    return row ? Number(row.retry_at) : 0;
  }
  deferRequests(fingerprint: string, retryAt: number) {
    this.db
      .prepare(
        `INSERT INTO rate_limits(fingerprint,retry_at) VALUES(?,?)
      ON CONFLICT(fingerprint) DO UPDATE SET retry_at=max(retry_at,excluded.retry_at)`,
      )
      .run(fingerprint, retryAt);
  }
  bindOwner(fingerprint: string, verified: Owner) {
    if (!fingerprint || !verified.user || !verified.key)
      throw new Error("Missing SeaPeople identity");
    return this.transaction(() => {
      const local = { user: "", key: fingerprint };
      const existing = this.resolve(local);
      if (existing.user) {
        if (existing.user !== verified.user || existing.key !== verified.key)
          throw new Error(
            "SeaPeople credential belongs to a different identity",
          );
        return false;
      }
      // Never join an ongoing passage to a second overlapping recording.
      const overlap = this.db
        .prepare(
          `SELECT 1 FROM passages a JOIN passages b
        ON (a.arrival IS NULL OR a.arrival >= b.departure) AND (b.arrival IS NULL OR b.arrival >= a.departure)
        WHERE a.user='' AND a.key=? AND b.user=? AND b.key=? LIMIT 1`,
        )
        .get(fingerprint, verified.user, verified.key);
      if (overlap)
        throw new Error(
          "Overlapping passage histories require review before binding",
        );
      this.db
        .prepare(
          "INSERT INTO credential_bindings(fingerprint,user,key) VALUES(?,?,?)",
        )
        .run(fingerprint, verified.user, verified.key);
      this.db
        .prepare("UPDATE passages SET user=?,key=? WHERE user='' AND key=?")
        .run(verified.user, verified.key, fingerprint);
      const evidence = this.db
        .prepare(
          "SELECT motion,since,timestamp FROM navigation_evidence WHERE user='' AND key=?",
        )
        .get(fingerprint) as NavigationEvidence | undefined;
      if (evidence) {
        this.remember(verified, evidence);
        this.db
          .prepare("DELETE FROM navigation_evidence WHERE user='' AND key=?")
          .run(fingerprint);
      }
      this.db
        .prepare(
          `INSERT OR IGNORE INTO paused_controls(user,key)
        SELECT ?,? FROM paused_controls WHERE user='' AND key=?`,
        )
        .run(verified.user, verified.key, fingerprint);
      this.db
        .prepare("DELETE FROM paused_controls WHERE user='' AND key=?")
        .run(fingerprint);
      return true;
    });
  }
  begin(owner: Owner, departure: string) {
    owner = this.resolve(owner);
    return Number(
      this.db
        .prepare("INSERT INTO passages(user,key,departure) VALUES(?,?,?)")
        .run(owner.user, owner.key, millis(departure)).lastInsertRowid,
    );
  }
  finish(id: number, arrival: string, action: PassageAction = "save") {
    const time = millis(arrival);
    const result = this.db
      .prepare(
        `UPDATE passages SET arrival=?,action=? WHERE id=? AND arrival IS NULL
      AND departure<=?`,
      )
      .run(time, action, id, time);
    if (!result.changes) throw new Error("Invalid passage end");
  }
  controlsPaused(owner: Owner) {
    owner = this.resolve(owner);
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM paused_controls WHERE user=? AND key=?")
        .get(owner.user, owner.key),
    );
  }
  resumeControls(owner: Owner) {
    owner = this.resolve(owner);
    this.db
      .prepare("DELETE FROM paused_controls WHERE user=? AND key=?")
      .run(owner.user, owner.key);
  }
  beginControlled(owner: Owner, departure: string) {
    return this.transaction(() => {
      owner = this.resolve(owner);
      const latest = this.latest(owner);
      this.resumeControls(owner);
      if (latest?.arrival === null) return latest.id;
      if (latest && millis(departure) < latest.arrival)
        throw new Error("Departure precedes the previous arrival");
      return this.begin(owner, departure);
    });
  }
  finishControlled(
    owner: Owner,
    id: number,
    arrival: string,
    action: PassageAction,
  ) {
    this.transaction(() => {
      owner = this.resolve(owner);
      if (this.latest(owner)?.id !== id)
        throw new Error("Passage does not belong to the active recording");
      this.finish(id, arrival, action);
      this.db
        .prepare("INSERT OR IGNORE INTO paused_controls(user,key) VALUES(?,?)")
        .run(owner.user, owner.key);
    });
  }
  latest(owner: Owner) {
    owner = this.resolve(owner);
    return this.db
      .prepare(
        "SELECT * FROM passages WHERE user=? AND key=? ORDER BY departure DESC,id DESC LIMIT 1",
      )
      .get(owner.user, owner.key) as PassageRow | undefined;
  }
  evidence(owner: Owner) {
    owner = this.resolve(owner);
    return this.db
      .prepare(
        "SELECT motion,since,timestamp FROM navigation_evidence WHERE user=? AND key=?",
      )
      .get(owner.user, owner.key) as NavigationEvidence | undefined;
  }
  remember(owner: Owner, evidence: NavigationEvidence) {
    owner = this.resolve(owner);
    this.db
      .prepare(
        "INSERT INTO navigation_evidence(user,key,motion,since,timestamp) VALUES(?,?,?,?,?) ON CONFLICT(user,key) DO UPDATE SET motion=excluded.motion,since=excluded.since,timestamp=excluded.timestamp WHERE excluded.timestamp >= navigation_evidence.timestamp",
      )
      .run(
        owner.user,
        owner.key,
        evidence.motion,
        evidence.since,
        evidence.timestamp,
      );
  }
  next(owner: Owner) {
    owner = this.resolve(owner);
    return this.db
      .prepare(
        "SELECT * FROM passages WHERE user=? AND key=? AND phase NOT IN ('saved','discarded','dismissed') ORDER BY departure,id LIMIT 1",
      )
      .get(owner.user, owner.key) as PassageRow | undefined;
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
      .prepare(
        "UPDATE passages SET phase=?,since=? WHERE id=? AND phase=? AND since IS ? AND cursor IS ?",
      )
      .run(phase, since, p.id, p.phase, p.since, p.cursor);
    if (!result.changes)
      throw new Error("Passage changed during synchronization");
  }
  review(p: Passage, reason: string) {
    const result = this.db
      .prepare(
        "UPDATE passages SET phase='review',reviewReason=? WHERE id=? AND phase=? AND since IS ? AND cursor IS ?",
      )
      .run(reason, p.id, p.phase, p.since, p.cursor);
    if (!result.changes)
      throw new Error("Passage changed during synchronization");
  }
  dismissReviewed(owner: Owner, id: number, nowISO: string) {
    this.transaction(() => {
      owner = this.resolve(owner);
      const passage = this.next(owner);
      if (passage?.id !== id || passage.phase !== "review")
        throw new Error("Passage is not awaiting review");
      const now = millis(nowISO);
      if (passage.arrival === null) {
        if (now < passage.departure)
          throw new Error("Dismissal precedes departure");
        this.finish(id, nowISO, passage.action);
        this.db
          .prepare(
            "INSERT OR IGNORE INTO paused_controls(user,key) VALUES(?,?)",
          )
          .run(owner.user, owner.key);
      }
      this.transition(passage, "dismissed");
    });
  }
  acknowledge(p: Passage, last: Fix) {
    const cursor = millis(last.t);
    if (p.cursor !== null && cursor <= p.cursor)
      throw new Error("Upload cursor must advance");
    const result = this.db
      .prepare(
        "UPDATE passages SET cursor=? WHERE id=? AND phase='uploading' AND since IS ? AND cursor IS ?",
      )
      .run(cursor, p.id, p.since, p.cursor);
    if (!result.changes)
      throw new Error("Passage changed during synchronization");
  }
  saved(p: Passage) {
    this.complete(p, "saved");
  }
  discarded(p: Passage) {
    this.complete(p, "discarded");
  }
  private complete(p: Passage, phase: "saved" | "discarded") {
    this.transaction(() => {
      this.transition(p, phase);
      if (
        this.db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='fixes'",
          )
          .get()
      )
        this.db.prepare("DELETE FROM fixes WHERE passage=?").run(p.id);
    });
  }
  close() {
    this.db.close();
  }
}
