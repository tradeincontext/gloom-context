import { createThrottledFetch } from "gloomberb/utils";

import { readRefusal } from "./account";
import { CONTEXT_ORIGIN } from "./types";

/**
 * The Circuit inside Gloom.
 *
 * Context serves a DATA-FREE shell at /embed/circuit. It needs no session, and it draws the member's armed strategy
 * from what this pane posts to it: the pane reads Context with the member's token and hands the frame the result.
 * The token never enters the frame, and the state is posted only to Context's own origin.
 *
 * The contract between the pane and the frame:
 *   frame -> pane  {type: "circuit:ready"}            once the shell has loaded (carries nothing)
 *   pane -> frame  {type: "er:state", detail: {state, signedOut?, error?}}   after ready, and on every poll (5 s)
 *   pane -> frame  {type: "er:log", detail: <GET /api/engine-room/log body>} once per armed strategy and ET day
 */

export const CIRCUIT_EMBED_URL = `${CONTEXT_ORIGIN}/embed/circuit`;
export const CIRCUIT_PAGE_URL = `${CONTEXT_ORIGIN}/engine-room`;
export const CIRCUIT_POLL_MS = 5_000;

const circuitFetch = createThrottledFetch({
  requestsPerMinute: 30,
  maxRetries: 0,
  timeoutMs: 10_000,
  backoffBaseMs: 500,
  dedupeGetRequests: false,
  defaultHeaders: { Accept: "application/json" },
});

export type StateDetail = { state: unknown; signedOut?: boolean; error?: string };

export type CircuitRead =
  | { kind: "ok"; state: Record<string, unknown> }
  | { kind: "revoked" }
  | { kind: "rate_limited"; retryAfter: number }
  | { kind: "unavailable"; retryAfter: number; message: string }
  | { kind: "error"; message: string };

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** The er:state message for one read. Pure. Without a token the shell is told the member is signed out. */
export function stateMessage(read: CircuitRead | null): { type: "er:state"; detail: StateDetail } {
  if (read === null || read.kind === "revoked") return { type: "er:state", detail: { state: null, signedOut: true } };
  if (read.kind === "ok") return { type: "er:state", detail: { state: read.state } };
  const error = read.kind === "rate_limited" ? "Context asked us to slow down." : read.message;
  return { type: "er:state", detail: { state: null, error } };
}

/** When to fetch the log again: once per armed strategy and ET day. null = nothing armed, send no log. Pure. */
export function logKey(state: unknown): string | null {
  const s = obj(state);
  const armed = obj(s.armed);
  const id = armed.id ?? armed.name;
  const day = obj(s.market).day;
  if (id === undefined || id === null || id === "" || typeof day !== "string") return null;
  return `${String(id)}|${day}`;
}

/**
 * Whether a message event is the Circuit shell saying it is ready. Pure. It must come from Context's origin AND from
 * this pane's own frame, so another frame (or another Circuit pane) cannot pull this member's state.
 */
export function isReady(ev: { origin?: string; source?: unknown; data?: unknown }, frameWindow: unknown): boolean {
  if (ev.origin !== CONTEXT_ORIGIN || !frameWindow || ev.source !== frameWindow) return false;
  const d = typeof ev.data === "string" ? safeParse(ev.data) : ev.data;
  return obj(d).type === "circuit:ready";
}

type MessageListener = (ev: MessageEvent) => void;
type MessageWindow = {
  addEventListener(type: "message", listener: MessageListener): void;
  removeEventListener(type: "message", listener: MessageListener): void;
};

/**
 * The window the pane hears the frame on, or null where there is none to listen on. Pure. Gloom's terminal has no
 * DOM window, and a terminal host can leave an object named window with no event methods, so checking that a window
 * exists is not enough.
 */
export function messageWindow(scope: { window?: unknown } = globalThis as { window?: unknown }): MessageWindow | null {
  const w = obj(scope.window);
  return typeof w.addEventListener === "function" && typeof w.removeEventListener === "function"
    ? (scope.window as MessageWindow)
    : null;
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

async function getJson(path: string, token: string, signal?: AbortSignal): Promise<{ status: number; body: unknown; ok: boolean }> {
  const res = await circuitFetch.fetch(`${CONTEXT_ORIGIN}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal });
  return { status: res.status, ok: res.ok, body: await res.json().catch(() => ({})) };
}

/** GET /api/agent/v1/engine-room/state with the member's token. */
export async function readCircuitState(token: string, signal?: AbortSignal): Promise<CircuitRead> {
  try {
    const r = await getJson("/api/agent/v1/engine-room/state", token, signal);
    if (!r.ok) return readRefusal(r.status, r.body);
    const body = obj(r.body);
    if (body.ok === false) {
      // Context could not see the engine: say so, never an empty circuit
      return { kind: "unavailable", retryAfter: 30, message: typeof body.error === "string" ? body.error : "Context could not see the engine just now." };
    }
    return { kind: "ok", state: body };
  } catch (e) {
    if (signal?.aborted) return { kind: "error", message: "cancelled" };
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

/** GET /api/agent/v1/engine-room/log (today's judged bars). null when it fails: the log is optional. */
export async function readCircuitLog(token: string, signal?: AbortSignal): Promise<unknown | null> {
  try {
    const r = await getJson("/api/agent/v1/engine-room/log", token, signal);
    return r.ok && obj(r.body).ok !== false ? r.body : null;
  } catch {
    return null;
  }
}
