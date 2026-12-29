// Packaged Electron ignores the development executable's -r option. Give a
// disposable copy a test-only entry point before opening any windows. The real
// ASAR, native code and backend are copied intact. Never edit the original app.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { asarEntries } from "./asar";

const bootstrap = `try {
  require("./quiet-windows-preload.cjs");
  require("./program.asar/out/main/index.js");
} catch (error) {
  console.error(error);
  require("electron").app.exit(1);
}
`;

export function installQuietEntry(resources: string) {
  assert(lstatSync(resources).isDirectory());
  const archive = join(resources, "app.asar");
  assert(lstatSync(archive).isFile());
  const metadata = asarEntries(archive).find((entry) => entry.path === "package.json");
  assert(metadata && !metadata.unpacked);
  const pkg = JSON.parse(metadata.bytes().toString("utf8"));
  assert.equal(pkg.name, "@kepler/desktop");
  assert.equal(pkg.main, "out/main/index.js", "Unexpected package entry point");
  const entry = join(resources, "app");
  mkdirSync(entry);
  renameSync(archive, join(entry, "program.asar"));
  copyFileSync(
    join(__dirname, "quiet-windows-preload.cjs"),
    join(entry, "quiet-windows-preload.cjs"),
  );
  writeFileSync(join(entry, "package.json"), JSON.stringify({ ...pkg, main: "quiet.cjs" }));
  writeFileSync(join(entry, "quiet.cjs"), bootstrap);
}

function makeQuietCopy(executable: string, temp: string) {
  const exe = resolve(executable);
  const mac = process.platform === "darwin";
  assert(mac || process.platform === "win32");
  assert.match(basename(exe), mac ? /^(Memento|Kepler)$/ : /^(Memento|Kepler)\.exe$/i);
  const source = mac ? resolve(exe, "../../..") : dirname(exe);
  if (mac) assert.equal(relative(source, exe), join("Contents", "MacOS", basename(exe)));
  const resources = mac ? join("Contents", "Resources") : "resources";
  assert(lstatSync(join(source, resources, "app.asar")).isFile());
  assert(lstatSync(join(source, resources, "kepler", "host.js")).isFile());
  const app = join(temp, basename(source));
  cpSync(source, app, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
  });
  assert(lstatSync(app).isDirectory());
  if (mac) assert(lstatSync(join(app, "Contents")).isDirectory());
  installQuietEntry(join(app, resources));
  if (mac) {
    execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", app]);
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  }
  return join(app, relative(source, exe));
}

// Playwright runs this once in the parent and calls the returned cleanup after
// workers exit. On Windows, deleting the executable in a worker's exit handler
// can block that worker indefinitely after a forced renderer crash.
export default function setupQuietPackage() {
  const original = process.env.KEPLER_AUDIT_EXE;
  if (!original || process.env.SHOW_TEST_WINDOWS) return;
  const temp = mkdtempSync(join(tmpdir(), "memento-quiet-"));
  const cleanup = () => {
    process.env.KEPLER_AUDIT_EXE = original;
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    process.env.KEPLER_AUDIT_EXE = makeQuietCopy(original, temp);
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

// A different Playwright config might omit global setup. Never fall back to
// launching the original app, which ignores Electron's development preload.
export function verifiedQuietPackage(executable: string) {
  const resources =
    process.platform === "darwin"
      ? resolve(executable, "../../Resources")
      : join(dirname(executable), "resources");
  const entry = join(resources, "app");
  assert(!existsSync(join(resources, "app.asar")), "Refusing to launch the original app");
  assert.equal(JSON.parse(readFileSync(join(entry, "package.json"), "utf8")).main, "quiet.cjs");
  assert.equal(readFileSync(join(entry, "quiet.cjs"), "utf8"), bootstrap);
  const preload = "quiet-windows-preload.cjs";
  assert(
    readFileSync(join(entry, preload)).equals(readFileSync(join(__dirname, preload))),
    "Unexpected quiet preload",
  );
  return executable;
}
