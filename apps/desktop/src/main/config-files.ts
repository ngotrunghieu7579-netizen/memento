// Open the file (area 1, CF-7): when one of Claude's settings files can't be read, the window
// offers to open it. Only those files, by name, are ever opened, so a path the renderer was
// tricked into sending can't run a program.
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { shell } from "electron";
import { isNetworkPath } from "./folders";

/**
 * The files a connect failure or warning can name for Open the file: Claude Desktop's config,
 * Claude Code's settings.json and its .claude.json (connect/apply.ts readJsonObject's callers).
 */
const CONFIG_FILE_NAMES = new Set(["claude_desktop_config.json", "settings.json", ".claude.json"]);

/** An existing local file with one of those names. Links are followed before the check. */
function configFile(path: unknown): string | null {
  if (typeof path !== "string" || path === "" || isNetworkPath(path) || !isAbsolute(path)) {
    return null;
  }
  try {
    const real = realpathSync(path);
    if (isNetworkPath(real)) return null;
    return CONFIG_FILE_NAMES.has(basename(real).toLowerCase()) && statSync(real).isFile()
      ? real
      : null;
  } catch {
    return null;
  }
}

export function isOpenableConfigFile(path: unknown): path is string {
  return configFile(path) !== null;
}

/** Opens the file in the program Windows uses for it. Throws, with a sentence for the person, when it can't. */
export async function openConfigFile(path: unknown): Promise<void> {
  const file = configFile(path);
  if (!file) throw new Error("That settings file isn't there any more.");
  // Windows' own reason (an error number) means nothing to the person.
  const failure = await shell.openPath(file);
  if (failure) {
    throw new Error("Windows couldn't open that file.");
  }
}
