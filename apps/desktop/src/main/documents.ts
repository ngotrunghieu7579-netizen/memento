// Open in editor: the one kind of file the window may ask the shell to open. A project document
// is a Markdown file inside `<data>\projects\<project>\`; nothing else is opened, so a path the
// renderer was tricked into sending can't run a program.
import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { shell } from "electron";
import { isNetworkPath } from "./folders";

// Do not resolve the projects root through a junction and then trust the new root.
// Walk down from the configured data directory just as the document writer does.
function editorFile(path: unknown, dataDir: string): string | null {
  if (typeof path !== "string" || isNetworkPath(path) || !isAbsolute(path) || !/\.md$/i.test(path))
    return null;
  try {
    const inside = relative(join(dataDir, "projects"), path);
    if (!inside || isAbsolute(inside)) return null;
    const parts = inside.split(sep);
    if (parts.length < 2 || parts.some((part) => part.startsWith("."))) return null;
    const base = realpathSync(dataDir);
    let current = base;
    for (const part of ["projects", ...parts]) {
      current = join(current, part);
      const entry = lstatSync(current);
      if (
        entry.isSymbolicLink() ||
        (!entry.isDirectory() && (!entry.isFile() || entry.nlink !== 1))
      )
        return null;
    }
    const real = realpathSync(current);
    const file = lstatSync(real);
    const rel = relative(join(base, "projects"), real);
    if (isNetworkPath(real) || rel.startsWith("..") || isAbsolute(rel) || !/\.md$/i.test(real))
      return null;
    return file.isFile() && file.nlink === 1 ? real : null;
  } catch {
    return null;
  }
}

export function isOpenableDocument(path: unknown, dataDir: string): path is string {
  return editorFile(path, dataDir) !== null;
}

/** Opens a document in the system's editor for Markdown. Throws, with a sentence for the person, when it can't. */
export async function openDocument(path: unknown, dataDir: string): Promise<void> {
  const file = editorFile(path, dataDir);
  if (!file) {
    throw new Error("That document's file isn't there any more.");
  }
  const failure = await shell.openPath(file);
  if (failure) throw new Error(failure);
}
