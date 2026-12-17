import { createHash, sign, verify } from "node:crypto";

import { EVENT_LEGEND } from "@gladlog/analysis/src/analysis/coachingBatches";
import { EVENT_MENU_HEADER, menuEventIdsOfPrompt } from "@gladlog/analysis/src/analysis/findingsCount";
import type { CandidateEvent } from "@gladlog/analysis/src/analysis/types";

import { signingKey, verificationKey } from "./archiveKeys";
import { validEntry } from "./archiveSchema";

type Entry = Pick<CandidateEvent, "id" | "decisionEvidence" | "repeatedControls">;
export interface DecisionArchive {
  version: 2;
  signature: string;
  entries: Entry[];
  checksum: string;
}

// A/B instructions can differ below the legend. Pair the sidecar with
// the exact round context and menu, independently of translated prose.
export function archiveMenu(prompt: string) {
  const lines = prompt.split("\n");
  const header = lines.indexOf(EVENT_MENU_HEADER);
  const legend = lines.indexOf(EVENT_LEGEND, header + 1);
  const ids = menuEventIdsOfPrompt(lines);
  if (!ids || header < 1 || header !== lines.lastIndexOf(EVENT_MENU_HEADER) ||
      legend < 0 || legend !== lines.lastIndexOf(EVENT_LEGEND))
    throw Error("Missing or ambiguous decision archive menu");
  if (lines.some((line, i) => (i < header || i > legend) && /^\s*- id=/.test(line)))
    throw Error("Unexpected event outside decision archive menu");
  const rows = lines.slice(header + 1, legend).join("\n").trimEnd();
  if (ids.length ? rows.split("\n").length !== ids.length : rows.trim() !== "(none)")
    throw Error("Incomplete decision archive menu");
  return { ids, lines, legend, block: rows, prefix: lines.slice(0, legend).join("\n") };
}

function checksum(prefix: string, entries: Entry[]) {
  return createHash("sha256")
    .update(JSON.stringify([prefix, entries]))
    .digest("hex");
}

function payload(digest: string) {
  return Buffer.from("gladlog/decision-archive/v2:" + digest);
}

export function archiveDecisions(prompt: string, events: readonly CandidateEvent[]): DecisionArchive {
  // Only archive an unambiguous binding on both sides. A filtered prompt
  // need not include every event from the source round.
  const { ids: menu, prefix } = archiveMenu(prompt);
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const e of events) {
    if (ids.has(e.id)) duplicates.add(e.id);
    ids.add(e.id);
  }
  for (const { id, decisionEvidence, repeatedControls } of events) {
    if (!validEntry({ id, decisionEvidence, repeatedControls }))
      throw Error("Invalid decision archive evidence for " + id);
  }
  const entries = events
    .filter(e => !duplicates.has(e.id) && menu.filter(id => id === e.id).length === 1 &&
      (e.decisionEvidence?.length || e.repeatedControls?.length))
    .map(({id, decisionEvidence, repeatedControls}) => ({ id, decisionEvidence, repeatedControls }));
  const digest = checksum(prefix, entries);
  const signature = sign(null, payload(digest), signingKey()).toString("base64");
  return { version: 2, entries, checksum: digest, signature };
}

export function restoreArchive(
  { ids, prefix }: ReturnType<typeof archiveMenu>,
  events: CandidateEvent[],
  archive: DecisionArchive,
) {
  if (ids.length !== events.length || events.some((e, i) => e.id !== ids[i]) ||
      archive?.version !== 2 || !Array.isArray(archive.entries) ||
      typeof archive.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(archive.signature) ||
      archive.checksum !== checksum(prefix, archive.entries))
    throw Error("Mismatched decision archive. 需要从原始对局重新生成签名归档。");
  const signature = Buffer.from(archive.signature, "base64");
  if (signature.toString("base64") !== archive.signature ||
      !verify(null, payload(archive.checksum), verificationKey(), signature))
    throw Error("Invalid decision archive signature");
  const assignments = new Map<CandidateEvent, Entry>();
  const bound = new Set<string>();
  for (const entry of archive.entries) {
    if (!validEntry(entry) || !(entry.decisionEvidence?.length || entry.repeatedControls?.length))
      throw Error("Invalid decision archive entry");
    const matches = events.filter(e => e.id === entry.id);
    if (matches.length !== 1 || bound.has(entry.id))
      throw Error("Unbound or repeated decision archive entry");
    bound.add(entry.id);
    assignments.set(matches[0]!, entry);
  }
  for (const [event, entry] of assignments) {
    if (entry.decisionEvidence) event.decisionEvidence = entry.decisionEvidence;
    if (entry.repeatedControls) event.repeatedControls = entry.repeatedControls;
  }
}
