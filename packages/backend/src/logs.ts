import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";

export const MAX_LOG_BYTES = 1024 * 1024;
const MAX_LINE = 8192;
const KEEP = 3;
const noFollow = constants.O_NOFOLLOW ?? 0;

/** Defense in depth for provider errors, signed URLs and pasted diagnostics.
 * Call sites still must never log prompts, responses or configuration bodies. */
export function redactSecrets(line: string): string {
  return line
    .slice(0, MAX_LINE)
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replace(
      /(\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*["']?\s*[:=]\s*).*/gi,
      "$1[redacted]",
    )
    .replace(/(\b(?:basic|bearer)\s+)[^\s,;]+/gi, "$1[redacted]")
    .replace(/(https?:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/([?&][^\s=?&#]{1,128}=)[^\s&#]+/g, "$1[redacted]")
    .replace(
      /((?:api[-_]?key|access[-_]?token|refresh[-_]?token|claim[-_]?token|token|password|secret|signature|credential)\s*["']?\s*[:=]\s*)(?:"[^"]*"?|'[^']*'?|[^\s,;}]+)/gi,
      "$1[redacted]",
    )
    .replace(/\b(?:sk[-_]|kh1_|gh[pousr]_|github_pat_|AIza|xox[baprs]-)[\w.-]{8,}/g, "[redacted]")
    .trimEnd();
}

const rotated = (path: string, n: number) => (n === 0 ? path : path.replace(/\.log$/, `.${n}.log`));
function filePath(dataDir: string, file: string, create = false) {
  if (!/^[a-z0-9-]+(?:\.[12])?\.log$/.test(file)) return;
  const dir = join(dataDir, "logs");
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) return;
  const path = join(dir, file);
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry && (!entry.isFile() || entry.nlink !== 1)) return;
  return path;
}

/** Never follow log links, including while copying an old log to the clipboard. */
export function readLog(dataDir: string, file: string): string[] {
  try {
    const path = filePath(dataDir, file);
    if (!path) return [];
    const fd = openSync(path, constants.O_RDONLY | noFollow);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.nlink !== 1) return [];
      const start = Math.max(0, info.size - MAX_LOG_BYTES);
      const buffer = Buffer.alloc(info.size - start);
      const n = readSync(fd, buffer, 0, buffer.length, start);
      const lines = buffer.toString("utf8", 0, n).split(/\r?\n/);
      if (start > 0) lines.shift(); // An incomplete line may have lost its secret label.
      return lines.filter(Boolean).map(redactSecrets);
    } finally {
      closeSync(fd);
    }
  } catch {
    return [];
  }
}

/** Shared by Electron and the CLI. Never let a logging failure break an operation. */
export function appendLog(
  dataDir: string,
  file: string,
  line: string,
  maxBytes = MAX_LOG_BYTES,
): void {
  try {
    const path = filePath(dataDir, file, true);
    if (!path) return;
    if ((lstatSync(path, { throwIfNoEntry: false })?.size ?? 0) >= maxBytes) {
      rmSync(rotated(path, KEEP - 1), { force: true });
      for (let n = KEEP - 2; n >= 0; n--) {
        const source = rotated(path, n);
        if (lstatSync(source, { throwIfNoEntry: false })) renameSync(source, rotated(path, n + 1));
      }
    }
    const fd = openSync(
      path,
      constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | noFollow,
      0o600,
    );
    try {
      const info = fstatSync(fd);
      if (info.isFile() && info.nlink === 1)
        writeSync(fd, `${new Date().toISOString()} ${redactSecrets(line)}\n`);
    } finally {
      closeSync(fd);
    }
  } catch {
    /* Another process can rotate first, or the disk may be full. */
  }
}
