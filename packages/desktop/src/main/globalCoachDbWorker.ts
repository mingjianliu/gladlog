import { type CoachDb, openCoachDb } from "./globalCoachDb";
import type { DbReply, DbRequest } from "./globalCoachDbClient";
import { momentDetails } from "./globalCoachDetail";

let db: CoachDb | null = null;

function answer(m: DbRequest): unknown {
  if (m.op === "open") {
    db?.close();
    db = null;
    db = openCoachDb(m);
    const { ledger, coverage, schema } = db;
    return { ledger, coverage, schema };
  }
  if (m.op === "details") return momentDetails(m);
  if (!db) throw new Error("no database is open");
  return m.op === "query" ? db.query(m.sql) : db.moments(m.sql);
}

// An Electron utility process (globalCoachDbProcess.ts).
const port = process.parentPort;
port?.on("message", ({ data: m }: { data: DbRequest }) => {
  let reply: DbReply;
  try {
    reply = { id: m.id, value: answer(m) };
  } catch (e) {
    reply = { id: m.id, error: e instanceof Error ? e.message : String(e) };
  }
  port.postMessage(reply);
});
