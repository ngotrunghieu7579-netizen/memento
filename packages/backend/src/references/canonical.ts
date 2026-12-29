// Whether a local path names its file directly: no junction, symbolic link or other redirect on
// the way (final review I3). A grant covers a path as written, so a path that resolves elsewhere is
// treated as outside every grant. `relative`, not string equality, so the letter case on Windows
// doesn't refuse a legitimate path. It only compares text, so 8.3 short names (C:\Users\RUNNER~1)
// are checked name by name. Throws when the path does not exist.
// A leaf: Handoffs and memory references both use it.
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, parse, relative, resolve, sep } from "node:path";

// macOS exposes temporary files through /var and /tmp. Accept only the
// exact system mapping, never a further redirect within an approved path.
export function macSystemPath(path: string): string {
  return process.platform === "darwin" &&
    /^\/(var|tmp)\//.test(path) &&
    !path.split("/").includes("..")
    ? `/private${path}`
    : path;
}

// Whether a Windows path differs from its real path only by 8.3 short names. Each name must stay
// in its own parent and must not be a link, so a junction with a short name is still refused.
function onlyShortNames(path: string): boolean {
  const full = resolve(path);
  const { root } = parse(full);
  let real = realpathSync.native(root);
  if (relative(root, real) !== "") return false;
  for (const name of relative(root, full).split(sep)) {
    const next = join(real, name);
    if (lstatSync(next).isSymbolicLink()) return false;
    const actual = realpathSync.native(next);
    if (relative(real, dirname(actual)) !== "") return false;
    if (relative(next, actual) !== "" && !/~\d/.test(name)) return false;
    real = actual;
  }
  return true;
}

/** The real path of a file or folder reached directly, or null when a link is on the way. */
export function directPath(path: string): string | null {
  const actual = realpathSync.native(path);
  if (relative(path, actual) === "" || actual === macSystemPath(path)) return actual;
  return process.platform === "win32" && onlyShortNames(path) ? actual : null;
}

export function canonicalFile(path: string): boolean {
  return directPath(path) !== null;
}

/**
 * Whether the folders above a path are reached directly: the nearest one that exists must be
 * canonical. Checked before anything is said about the path itself, so a path through a junction
 * or link tells nothing about what lies behind it, not even whether it exists or is a folder.
 * A junction that leads nowhere counts as a redirect too.
 */
export function canonicalFolder(path: string): boolean {
  for (let dir = dirname(path); ; ) {
    let exists = true;
    try {
      lstatSync(dir);
    } catch {
      exists = false;
    }
    if (exists) {
      try {
        return canonicalFile(dir);
      } catch {
        return false;
      }
    }
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}
