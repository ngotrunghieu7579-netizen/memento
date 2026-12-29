// Both the desktop and CLI use the same privacy, file and rotation rules.
import { join } from "node:path";
import { appendLog, MAX_LOG_BYTES, readLog } from "@kepler/backend/logs";
export const LOG_FILE = "app.log";
export const MAX_BYTES = MAX_LOG_BYTES;
export interface AppLog {
  readonly dir: string;
  write(line: string): void;
  tail(n: number): string[];
}
export function logsDir(dataDir: string) {
  return join(dataDir, "logs");
}
export function createLog(dataDir: string, maxBytes = MAX_BYTES): AppLog {
  return {
    dir: logsDir(dataDir),
    write(line) {
      appendLog(dataDir, LOG_FILE, line, maxBytes);
    },
    tail(n) {
      return [...readLog(dataDir, "app.1.log"), ...readLog(dataDir, LOG_FILE)].slice(-n);
    },
  };
}
