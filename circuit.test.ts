import { describe, expect, test } from "bun:test";

import { isReady, logKey, messageWindow, stateMessage } from "./circuit";
import { CONTEXT_ORIGIN } from "./types";

const frame = { name: "the pane's own frame" };
const state = { ok: true, armed: { id: "p_1", name: "Dip" }, market: { day: "2026-11-19", phase: "rth" } };

describe("stateMessage", () => {
  test("a read sends the exact body as state", () => {
    expect(stateMessage({ kind: "ok", state })).toEqual({ type: "er:state", detail: { state } });
  });
  test("no token, or a revoked one, says signed out", () => {
    expect(stateMessage(null).detail).toEqual({ state: null, signedOut: true });
    expect(stateMessage({ kind: "revoked" }).detail.signedOut).toBe(true);
  });
  test("a failure says it could not see, never an empty state", () => {
    const m = stateMessage({ kind: "unavailable", retryAfter: 30, message: "feed gone" });
    expect(m.detail).toEqual({ state: null, error: "feed gone" });
    expect(stateMessage({ kind: "rate_limited", retryAfter: 60 }).detail.error).toBeTruthy();
  });
});

describe("logKey", () => {
  test("one log per armed strategy and ET day", () => {
    expect(logKey(state)).toBe("p_1|2026-11-19");
    expect(logKey({ ...state, market: { day: "2026-11-20" } })).toBe("p_1|2026-11-20");
  });
  test("nothing armed sends no log", () => {
    expect(logKey({ ok: true, armed: null, market: { day: "2026-11-19" } })).toBeNull();
    expect(logKey(null)).toBeNull();
  });
});

describe("isReady", () => {
  const ready = { type: "circuit:ready" };
  test("accepts ready from Context's origin and this pane's frame", () => {
    expect(isReady({ origin: CONTEXT_ORIGIN, source: frame, data: ready }, frame)).toBe(true);
    expect(isReady({ origin: CONTEXT_ORIGIN, source: frame, data: JSON.stringify(ready) }, frame)).toBe(true);
  });
  test("refuses another origin, another frame, or another message", () => {
    expect(isReady({ origin: "https://evil.example", source: frame, data: ready }, frame)).toBe(false);
    expect(isReady({ origin: "https://tradeincontext.com", source: frame, data: ready }, frame)).toBe(false);
    expect(isReady({ origin: CONTEXT_ORIGIN, source: { other: true }, data: ready }, frame)).toBe(false);
    expect(isReady({ origin: CONTEXT_ORIGIN, source: frame, data: { type: "er:state" } }, frame)).toBe(false);
    expect(isReady({ origin: CONTEXT_ORIGIN, source: frame, data: "not json" }, frame)).toBe(false);
    expect(isReady({ origin: CONTEXT_ORIGIN, source: undefined, data: ready }, undefined)).toBe(false);
  });
});

describe("messageWindow", () => {
  test("a DOM window is listened on", () => {
    const window = { addEventListener() {}, removeEventListener() {} };
    expect(messageWindow({ window })).toBe(window);
  });
  test("no window, or one with no event methods (a terminal), is not", () => {
    expect(messageWindow({})).toBeNull();
    expect(messageWindow({ window: undefined })).toBeNull();
    expect(messageWindow({ window: { requestAnimationFrame() {} } })).toBeNull();
  });
});
