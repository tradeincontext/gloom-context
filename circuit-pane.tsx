import { createElement, useEffect, useRef, useState } from "react";

import { useExternalLinkFooter } from "gloomberb/components";
import { usePluginState } from "gloomberb/react";
import { colors } from "gloomberb/theme";
import type { PaneProps } from "gloomberb/types/plugin";
import { Box, Text, useUiCapabilities } from "gloomberb/ui";

import { TOKEN_STATE_KEY, isBrowserHost, looksLikeToken } from "./account";
import {
  CIRCUIT_EMBED_URL,
  CIRCUIT_PAGE_URL,
  CIRCUIT_POLL_MS,
  isReady,
  logKey,
  messageWindow,
  readCircuitLog,
  readCircuitState,
  stateMessage,
  type CircuitRead,
} from "./circuit";
import { CIRCUIT_PANE_ID, CONTEXT_HOST, CONTEXT_ORIGIN } from "./types";

/**
 * Context: the Circuit (CIR). The member's armed intraday strategy drawn live, inside Gloom.
 *
 * The frame is Context's data-free /embed/circuit shell. This pane reads the engine room with the token the member
 * connected in My Desks (CXA, same plugin state) and posts it to the frame, to Context's origin only. Without a
 * token the shell shows its signed-out state; connecting is done once, in CXA.
 */
export function ContextCircuitPane({ focused, width, height }: PaneProps) {
  const { nativePaneChrome } = useUiCapabilities();
  const [stored] = usePluginState<string>(TOKEN_STATE_KEY, "");
  // Gloom's browser version sends plugin requests through Gloom Cloud's proxy, so no token is used there (see account.ts)
  const token = looksLikeToken(stored) && !isBrowserHost() ? stored : "";
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const readyRef = useRef(false);
  const lastRef = useRef<CircuitRead | null>(null);
  const logKeyRef = useRef<string | null>(null);
  const [note, setNote] = useState<string>(token ? "connecting" : "not connected");

  const post = (msg: unknown) => {
    const w = frameRef.current?.contentWindow;
    if (w && readyRef.current) w.postMessage(msg, CONTEXT_ORIGIN);
  };

  // the shell says it is ready (after every load of the frame): send what we have at once.
  // Only where the frame is drawn: the terminal draws text instead, and has no DOM window to listen on.
  useEffect(() => {
    const host = nativePaneChrome ? messageWindow() : null;
    if (!host) return;
    const onMessage = (ev: MessageEvent) => {
      if (!isReady(ev, frameRef.current?.contentWindow)) return;
      readyRef.current = true;
      logKeyRef.current = null;           // a reloaded shell has no log yet
      post(stateMessage(token ? lastRef.current : null));
    };
    host.addEventListener("message", onMessage);
    return () => host.removeEventListener("message", onMessage);
  }, [token, nativePaneChrome]);

  // poll the engine room every 5 s while connected; back off when Context asks
  useEffect(() => {
    if (!token) {
      lastRef.current = null;
      setNote("not connected");
      post(stateMessage(null));
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    const tick = async () => {
      const read = await readCircuitState(token, controller.signal);
      if (!alive) return;
      lastRef.current = read;
      post(stateMessage(read));
      let wait = CIRCUIT_POLL_MS;
      if (read.kind === "ok") {
        setNote("live");
        const key = logKey(read.state);
        if (key && key !== logKeyRef.current && readyRef.current) {
          logKeyRef.current = key;
          const log = await readCircuitLog(token, controller.signal);
          if (alive && log) post({ type: "er:log", detail: log });
        }
      } else if (read.kind === "revoked") {
        setNote("connection revoked: reconnect in CXA");
        return;                           // stop polling a dead token
      } else if (read.kind === "rate_limited" || read.kind === "unavailable") {
        setNote(read.kind === "rate_limited" ? "slowed down by Context" : "Context could not see the engine");
        wait = Math.max(wait, read.retryAfter * 1000);
      } else {
        if (read.message !== "cancelled") setNote("could not reach Context");
      }
      timer = setTimeout(tick, wait);
    };
    tick();
    return () => {
      alive = false;
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [token]);

  useExternalLinkFooter({
    registrationId: CIRCUIT_PANE_ID,
    focused,
    url: CIRCUIT_PAGE_URL,
    source: CONTEXT_HOST,
    info: [{ id: "circuit-state", parts: [{ text: note, tone: note === "live" ? "positive" : "muted" }] }],
  });

  if (!nativePaneChrome) {
    return (
      <Box width={width} height={height} paddingLeft={1} paddingTop={1}>
        <Text fg={colors.textDim}>The Circuit shows inside the desktop app. Press o to open it on Context.</Text>
      </Box>
    );
  }

  return (
    <Box width={width} height={height}>
      {createElement("iframe", {
        ref: (el: HTMLIFrameElement | null) => {
          if (el !== frameRef.current) readyRef.current = false;
          frameRef.current = el;
        },
        src: CIRCUIT_EMBED_URL,
        title: "Context Circuit",
        referrerPolicy: "strict-origin-when-cross-origin",
        style: { width: "100%", height: "100%", border: 0, display: "block", background: "#070b14" },
      })}
    </Box>
  );
}
