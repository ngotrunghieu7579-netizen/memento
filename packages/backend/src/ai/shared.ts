// Shared provider details that do not depend on HTTP or an SDK.
import type { AskResult, NotReady, Usage } from "./types.js";

export const DEFAULT_TIMEOUT_MS = 120_000;

export const notReadyAt = (why: NotReady, retryAt: Date): AskResult => ({
  kind: "not_ready",
  why,
  retryAt,
});

export function parseReply(name: string, text: string, usage: Usage): AskResult {
  try {
    return { kind: "ok", reply: JSON.parse(text), usage };
  } catch {
    return { kind: "invalid", detail: `${name}'s reply was not the JSON asked for.`, usage };
  }
}

export const count = (value: unknown): number => (typeof value === "number" ? value : 0);
