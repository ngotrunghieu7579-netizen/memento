import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { diagnosticsText } from "../src/main/diagnostics";
import { createLog } from "../src/main/log";
import { appendLog } from "../src/main/network-log";

const root = () => mkdtempSync(join(tmpdir(), "privacy-"));

it("redacts secrets before persistence and again when copying legacy diagnostics", () => {
  const data = root();
  const lines = [
    "Authorization: Bearer private-sample-1",
    "X-API-Key: private-sample-2",
    '{"claim_token":"private-sample-3","apiKey":"private-sample-4"}',
    "https://someone:private-sample-5@example.invalid/files?token=private-sample-6&x=3",
    "Provider returned sk-ant-private-sample-7-123456 and kh1_private-sample-8-7890",
    "https://api.example.invalid/file?X-Amz-Signature=private-sample-9",
    "Cookie: key=private-sample-10; next=private-sample-11",
    "GOOGLE_API_KEY=private-sample-12",
  ];
  const log = createLog(data);
  for (const line of lines) {
    log.write(line);
    appendLog(data, "network.log", line);
  }
  for (const file of ["network.log", "app.log"]) {
    const text = readFileSync(join(data, "logs", file), "utf8");
    expect(text).not.toContain("private-sample");
    expect(text).toContain("[redacted]");
  }
  const text = diagnosticsText({
    version: "1",
    host: { status: "ready" },
    packaged: true,
    logLines: lines,
    extra: lines[0],
  });
  expect(text).not.toContain("private-sample");
  expect(text).toContain("[redacted]");
});
it("never reads or writes linked log files or directories", () => {
  const data = root(),
    outside = root();
  const dir = join(data, "logs");
  symlinkSync(outside, dir, "junction");
  const log = createLog(data);
  log.write("should never be written");
  appendLog(data, "network.log", "private");
  expect(readdirSync(outside)).toEqual([]);
  const data2 = root();
  const dir2 = join(data2, "logs");
  mkdirSync(dir2);
  const file = join(outside, "private.txt");
  writeFileSync(file, "personal");
  linkSync(file, join(dir2, "app.log"));
  linkSync(file, join(dir2, "network.log"));
  const linked = createLog(data2);
  linked.write("keep out");
  appendLog(data2, "network.log", "keep out");
  expect(linked.tail(5)).toEqual([]);
  expect(readFileSync(file, "utf8")).toBe("personal");
});
it("bounds error output and prevents extra log entries from untrusted line breaks", () => {
  const log = createLog(root());
  log.write(`warn\n2026-03-01T00:00:00Z fabricated\r\n${"x".repeat(30000)}`);
  const lines = log.tail(20);
  expect(lines).toHaveLength(1);
  expect(lines[0]?.length).toBeLessThan(9000);
});
it("describes the macOS kernel version correctly", () => {
  const text = diagnosticsText({
    version: "1",
    host: { status: "ready" },
    packaged: true,
    logLines: [],
    platform: "darwin",
    osRelease: "25.2.0",
  });
  expect(text).toContain("macOS (Darwin kernel): 25.2.0");
  expect(text).not.toContain("Windows version");
});
