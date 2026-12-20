import { OpenAIRealtimeWS } from "openai/realtime/ws";
import { openai } from "./client";
import { reportOpenAiUsage } from "./usage";

export interface RealtimeServerMessage {
  type: string;
  [key: string]: unknown;
}

/** A plain, open Realtime API connection: send events, hear every server event. */
export interface RealtimeLink {
  send(event: Record<string, unknown>): void;
  onEvent(handler: (event: RealtimeServerMessage) => void): void;
  onError(handler: (error: Error) => void): void;
  close(): void;
}

/**
 * Opens a server-side Realtime API WebSocket for one model and resolves once
 * it is open (the socket can't take events before then). The caller closes it.
 */
export async function openRealtimeLink(model: string, timeoutMs: number): Promise<RealtimeLink> {
  const rt = await OpenAIRealtimeWS.create(openai, { model });
  // Listen for errors from the very start: the SDK emits them on its own
  // emitter, and an error with no listener would crash the whole server.
  const errorHandlers: Array<(error: Error) => void> = [];
  let failure: Error | null = null;
  const fail = (error: Error) => {
    if (failure) return;
    failure = error;
    for (const handler of errorHandlers) handler(error);
  };
  rt.on("error", err => fail(err));
  rt.socket.on("close", () => fail(new Error("Realtime connection closed")));
  // Each finished response says what it used (text and audio tokens): numbers only.
  rt.on("event", event => {
    const done = event as unknown as { type?: string; response?: { usage?: unknown } };
    if (done.type === "response.done" && done.response?.usage) reportOpenAiUsage({ endpoint: "realtime", model, usage: done.response.usage });
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Realtime connection timed out"));
      rt.close();
    }, timeoutMs);
    rt.socket.once("open", () => {
      clearTimeout(timer);
      resolve();
    });
    errorHandlers.push(error => {
      clearTimeout(timer);
      reject(error);
    });
  });
  return {
    send: event => rt.send(event as never),
    onEvent: handler => rt.on("event", event => handler(event as unknown as RealtimeServerMessage)),
    onError: handler => {
      if (failure) handler(failure);
      else errorHandlers.push(handler);
    },
    close: () => {
      try {
        rt.close();
      } catch {
        // Already closed.
      }
    },
  };
}
