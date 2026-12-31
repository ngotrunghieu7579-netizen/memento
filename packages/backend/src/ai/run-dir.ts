import { join } from "node:path";

/**
 * The one folder every run starts in: neutral, so no project's CLAUDE.md or settings apply, and
 * fixed, so the capture sweep can tell these runs from the user's sessions and skip them.
 */
export function aiRunDir(dataDir: string): string {
  return join(dataDir, "ai");
}
