// Checks for values that arrive from outside (hook input, transcript file names, database
// rows) before they become a file name or a path under the data folder. Built-in modules
// only, so the hooks can use it.
import { lstatSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/** Claude Code's session ids are UUIDs; anything with a separator, a dot or odd characters is not one. */
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidSessionId(id: unknown): id is string {
  return typeof id === "string" && SESSION_ID.test(id) && !DEVICE.test(id);
}

/**
 * `relative` resolved under `dataDir`, or null when it would land outside it (`..`, an absolute
 * path to elsewhere). Case-insensitive on Windows.
 */
export function resolveInsideDataDir(dataDir: string, relative: string): string | null {
  return resolveInside(dataDir, relative);
}

/** `target` (relative to `rootDir`, or absolute) resolved, or null when it is not strictly inside `rootDir`. */
export function resolveInside(rootDir: string, target: string): string | null {
  const root = resolve(rootDir);
  const resolved = resolve(root, target);
  const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  return fold(resolved).startsWith(fold(root.endsWith(sep) ? root : root + sep)) ? resolved : null;
}

/** A regular file below a configured root, or a new file to create there.
 * Links, Windows junctions and alternate streams can defeat a text prefix check. */
export function directFile(root: string, target: string): string | null {
  const full = resolveInside(root, target);
  if (!full) return null;
  let current = resolve(root);
  const parts = relative(current, full).split(sep);
  try {
    for (const [index, part] of parts.entries()) {
      if (!part || (process.platform === "win32" && part.includes(":"))) return null;
      current = join(current, part);
      const entry = lstatSync(current, { throwIfNoEntry: false });
      if (!entry) break;
      if (index === parts.length - 1 ? !entry.isFile() || entry.nlink !== 1 : !entry.isDirectory())
        return null;
    }
  } catch {
    return null;
  }
  return full;
}

/** Managed transcripts use the native session ID, including across OS upgrades. */
export function storedTranscript(root: string, id: string, name: string) {
  if (!isValidSessionId(id) || name.replaceAll("\\", "/") !== `transcripts/${id}.jsonl`)
    return null;
  return directFile(root, join("transcripts", `${id}.jsonl`));
}
