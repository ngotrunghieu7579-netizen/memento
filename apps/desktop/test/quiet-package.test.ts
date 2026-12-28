import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import setupQuietPackage, { installQuietEntry, verifiedQuietPackage } from "./quiet-package";

// Only signing is simulated for the tiny synthetic bundle. The real packaged
// audit signs the actual Mac copy and verifies its signature before launch.
vi.mock("node:child_process", () => ({ execFileSync: vi.fn() }));

const temp: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of temp.splice(0)) rmSync(path, { force: true, recursive: true });
});

function fixture(main = "out/main/index.js") {
  const dir = mkdtempSync(join(tmpdir(), "quiet-test-"));
  temp.push(dir);
  const pkg = Buffer.from(JSON.stringify({ version: "0.1.0", name: "@kepler/desktop", main }));
  const header = Buffer.from(
    JSON.stringify({ files: { "package.json": { offset: "0", size: pkg.length } } }),
  );
  const lengths = Buffer.alloc(16);
  lengths.writeUInt32LE(8 + header.length, 4);
  lengths.writeUInt32LE(header.length, 12);
  const data = Buffer.concat([lengths, header, pkg]);
  writeFileSync(join(dir, "app.asar"), data);
  return { dir, data };
}

it("loads the quiet hooks before the unchanged packaged code, keeping the package identity", () => {
  const { dir, data } = fixture();
  installQuietEntry(dir);
  expect(existsSync(join(dir, "app.asar"))).toBe(false);
  const app = join(dir, "app");
  const pkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8"));
  expect(pkg).toMatchObject({ name: "@kepler/desktop", version: "0.1.0", main: "quiet.cjs" });
  expect(readFileSync(join(app, "program.asar"))).toEqual(data);
  expect(readFileSync(join(app, "quiet-windows-preload.cjs"))).toEqual(
    readFileSync(join(__dirname, "quiet-windows-preload.cjs")),
  );
  expect(readFileSync(join(app, "quiet.cjs"), "utf8")).toMatch(
    /require\("\.\/quiet-windows-preload.cjs"\)[\s\S]*require\("\.\/program.asar\/out\/main\/index.js"\)/,
  );
});

it("refuses an unrecognized package or existing bootstrap instead of launching visibly", () => {
  const other = fixture("other.js");
  expect(() => installQuietEntry(other.dir)).toThrow();
  expect(readFileSync(join(other.dir, "app.asar"))).toEqual(other.data);
  const { dir, data } = fixture();
  mkdirSync(join(dir, "app"));
  expect(() => installQuietEntry(dir)).toThrow();
  expect(readFileSync(join(dir, "app.asar"))).toEqual(data);
});

function fakeBundle(main?: string) {
  const { dir, data } = fixture(main);
  const mac = process.platform === "darwin";
  const base = mac ? join(dir, "Memento.app", "Contents") : join(dir, "win-unpacked");
  const exe = mac ? join(base, "MacOS", "Memento") : join(base, "Memento.exe");
  const resources = join(base, mac ? "Resources" : "resources");
  mkdirSync(join(resources, "kepler"), { recursive: true });
  mkdirSync(dirname(exe), { recursive: true });
  writeFileSync(exe, "fixture");
  writeFileSync(join(resources, "kepler", "host.js"), "");
  writeFileSync(join(resources, "app.asar"), data);
  vi.stubEnv("KEPLER_AUDIT_EXE", exe);
  vi.stubEnv("SHOW_TEST_WINDOWS", undefined);
  return { exe, resources };
}

const supported = process.platform === "darwin" || process.platform === "win32";
const copies = () => readdirSync(tmpdir()).filter((name) => name.startsWith("memento-quiet-"));

it.runIf(supported)(
  "shares a verified copy across workers and removes it at suite teardown",
  () => {
    const { exe, resources } = fakeBundle();
    const original = readFileSync(join(resources, "app.asar"));
    const before = copies();
    const cleanup = setupQuietPackage();
    expect(cleanup).toBeTypeOf("function");
    const prepared = process.env.KEPLER_AUDIT_EXE ?? "";
    try {
      expect(prepared).not.toBe(exe);
      expect(existsSync(prepared)).toBe(true);
      expect(copies()).toHaveLength(before.length + 1);
      expect(verifiedQuietPackage(prepared)).toBe(prepared);
      expect(copies()).toHaveLength(before.length + 1);
      expect(() => verifiedQuietPackage(exe)).toThrow(/original app/);
      const parent = dirname(prepared);
      const entry =
        process.platform === "darwin"
          ? join(parent, "..", "Resources", "app")
          : join(parent, "resources", "app");
      writeFileSync(join(entry, "quiet-windows-preload.cjs"), "");
      expect(() => verifiedQuietPackage(prepared)).toThrow(/preload/);
    } finally {
      cleanup?.();
    }
    expect(copies()).toEqual(before);
    expect(process.env.KEPLER_AUDIT_EXE).toBe(exe);
    expect(readFileSync(join(resources, "app.asar"))).toEqual(original);
  },
);

it.runIf(supported)("cleans a rejected package before any test worker can use it", () => {
  const { exe } = fakeBundle("other.js");
  const before = copies();
  expect(() => setupQuietPackage()).toThrow(/entry point/);
  expect(copies()).toEqual(before);
  expect(process.env.KEPLER_AUDIT_EXE).toBe(exe);
});

it("leaves a development run alone", () => {
  vi.stubEnv("KEPLER_AUDIT_EXE", undefined);
  vi.stubEnv("SHOW_TEST_WINDOWS", undefined);
  expect(setupQuietPackage()).toBeUndefined();
  expect(process.env.KEPLER_AUDIT_EXE).toBeUndefined();
});
