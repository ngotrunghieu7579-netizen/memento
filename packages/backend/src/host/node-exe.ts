// What Claude's configs run. Inside the installed app, process.execPath is Kepler.exe, Electron's own
// executable: it acts as Node only with ELECTRON_RUN_AS_NODE=1, which the configs set (connect/).
// In development the configs get a real Node, because a checkout has no Kepler.exe.
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { ConnectTarget } from "./host.js";

type Env = Record<string, string | undefined>;

function executable(path: string): boolean {
  if (!isAbsolute(path)) return false;
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Ignore empty and relative PATH entries. An explicit but unusable override never falls back. */
export function findNodeExe(
  env: Env = process.env,
  fallbackDirs: readonly string[] = [],
): string | null {
  const forced = env.KEPLER_NODE_EXE?.trim();
  if (forced) return executable(forced) ? forced : null;
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter);
  for (const entry of [...dirs, ...fallbackDirs]) {
    const dir = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!isAbsolute(dir)) continue;
    const file = join(dir, process.platform === "win32" ? "node.exe" : "node");
    if (executable(file)) return file;
  }
  return null;
}

/**
 * Where the configs point. The installed app (main sets KEPLER_APP_EXE to its own Kepler.exe) runs the
 * `kepler.js` beside host.js with Electron's runtime; a development build uses a Node found on this PC.
 * Null when there is none: connecting from the app then answers an error.
 */
export function connectTargetFor(keplerJs: string, env: Env = process.env): ConnectTarget | null {
  const appExe = env.KEPLER_APP_EXE?.trim();
  if (appExe) return { keplerJs, nodeExe: appExe, electronAsNode: true };
  const nodeExe = findNodeExe(env);
  return nodeExe ? { keplerJs, nodeExe } : null;
}
