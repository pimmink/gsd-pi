import { createHash } from "node:crypto";

/**
 * Private proposal: a neutral projection of an existing terminal *snapshot*,
 * not a notification, persisted event log, or proof of finality.
 *
 * The canonical run store has no persisted session owner/generation. A future
 * trusted dispatch caller must supply its live owner fence; arbitrary global
 * store discovery, replay after losing that fence, and child/headless callers
 * are intentionally ineligible.
 */
export interface ChildLifecycleOwner {
  sessionId: string;
  generation: number;
}
export interface ChildLifecycleScope {
  /** Explicit current opt-in; unspecified means disabled. */
  enabled?: boolean;
  interactiveRoot?: boolean;
  /** Captured by the trusted dispatch owner, NOT recovered from a run file. */
  dispatch?: ChildLifecycleOwner & { runId: string };
  /** Re-read synchronously from the current host owner before projecting. */
  currentOwner?: ChildLifecycleOwner;
}

export type ChildTerminalStatus = "succeeded" | "failed" | "interrupted";
export interface NeutralChildLifecycleRow {
  /** Stable opaque dispatch-slot identity; not a new event or storage key. */
  occurrenceId: string;
  status: ChildTerminalStatus;
}
export interface NeutralChildLifecycleSnapshot {
  schemaVersion: 1;
  source: "gsd";
  kind: "child-terminal-snapshot";
  audience: "local-only";
  rows: readonly NeutralChildLifecycleRow[];
}

const MAX_CHILDREN = 128;
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const OPAQUE_SESSION_ID = /^[a-zA-Z0-9_-]{1,128}$/;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function terminal(value: unknown): value is ChildTerminalStatus {
  return value === "succeeded" || value === "failed" || value === "interrupted";
}
function isoTime(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length !== 24) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : undefined;
}
function validOwner(value: ChildLifecycleOwner | undefined): value is ChildLifecycleOwner {
  return value !== undefined && value !== null && typeof value.sessionId === "string" && OPAQUE_SESSION_ID.test(value.sessionId)
    && Number.isSafeInteger(value.generation) && value.generation >= 0;
}
function aggregate(statuses: readonly ChildTerminalStatus[]): ChildTerminalStatus {
  // Existing deriveRunStatus precedence; never promote interruption/failure
  // into completion. Require the authoritative stored aggregate to agree.
  if (statuses.includes("interrupted")) return "interrupted";
  if (statuses.includes("failed")) return "failed";
  return "succeeded";
}
function occurrenceId(runId: string, index: number): string {
  // Dispatch uses crypto.randomUUID(); child array index belongs to that
  // dispatch. completedAt is rewritable and deliberately NOT in this hash.
  return createHash("sha256").update("gsd-local-child-slot-v1\0").update(runId).update("\0").update(String(index)).digest("hex");
}

/**
 * Pure, bounded, fail-closed. Pass an already-read canonical run snapshot and a
 * trusted current dispatch owner fence. Never scans or writes records, calls
 * cmux, touches PID liveness, emits notifications, or authorizes actions.
 *
 * A recovered liveness failure can later be corrected by the live dispatch.
 * Therefore the slot identity remains stable across status corrections; a
 * future neutral host must reconcile that conflict, not deduplicate by text,
 * status or completion timestamp and not assume an append-only event.
 */
export function projectChildLifecycleSnapshot(
  run: unknown,
  scope?: ChildLifecycleScope,
): NeutralChildLifecycleSnapshot | null {
  if (scope?.enabled !== true || scope.interactiveRoot !== true || !validOwner(scope.dispatch) || !validOwner(scope.currentOwner)) return null;
  const { dispatch, currentOwner } = scope;
  if (dispatch.sessionId !== currentOwner.sessionId || dispatch.generation !== currentOwner.generation
      || typeof dispatch.runId !== "string" || !UUID_V4.test(dispatch.runId)) return null;
  if (!record(run) || run.schemaVersion !== 1 || run.runId !== dispatch.runId
      || (run.mode !== "single" && run.mode !== "parallel" && run.mode !== "chain")
      || (run.contextMode !== "fresh" && run.contextMode !== "fork") || !terminal(run.status)
      || !Array.isArray(run.children) || run.children.length < 1 || run.children.length > MAX_CHILDREN) return null;
  if (run.mode === "single" && run.children.length !== 1) return null;
  const started = isoTime(run.startedAt), finished = isoTime(run.completedAt), updated = isoTime(run.updatedAt);
  if (started === undefined || finished === undefined || updated === undefined || finished < started || updated < finished) return null;
  const rows: NeutralChildLifecycleRow[] = [];
  for (let index = 0; index < run.children.length; index++) {
    const child: unknown = run.children[index];
    // The canonical writer uses children[index]. Never guess an index from
    // names or silently repair malformed duplicate or reordered slots.
    if (!record(child) || child.index !== index || !terminal(child.status)) return null;
    const completion = isoTime(child.completedAt);
    if (completion === undefined || completion < started || completion > finished) return null;
    rows.push({ occurrenceId: occurrenceId(dispatch.runId, index), status: child.status });
  }
  if (aggregate(rows.map(row => row.status)) !== run.status) return null;
  return { schemaVersion: 1, source: "gsd", kind: "child-terminal-snapshot", audience: "local-only", rows };
}
