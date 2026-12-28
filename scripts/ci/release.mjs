import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { blake2b } from "@noble/hashes/blake2.js";
import { load } from "js-yaml";
import semver from "semver";

export function checkCandidate(version, tag, changelog, shipped) {
  assert.equal(tag, `v${version}`, "The tag must match the desktop version");
  assert(
    semver.valid(version) === version && /^\d+\.\d+\.\d+(?:-beta\.\d+(?:\.\d+)*)?$/.test(version),
    "Use the stable or dotted beta update channel",
  );
  const sections = changelog
    .split(/^## /m)
    .slice(1)
    .filter((s) => s.split(/\s/)[0] === version);
  const [section] = sections;
  assert(
    sections.length === 1 &&
      /^\S+ \(\d{4}-\d{2}-\d{2}\)\r?\n/.test(section) &&
      /^### (New|Fixed|Changed|Known issues|Removed)$/m.test(section) &&
      /^- \S/m.test(section),
    "Missing release notes",
  );
  assert(
    shipped.some((tag) => semver.valid(tag)),
    "Missing release history",
  );
  for (const previous of shipped) {
    assert.notEqual(previous, tag, "This tag was already published");
    if (semver.valid(previous)) {
      assert(semver.gt(version, previous), `Candidate is older than or equal to ${previous}`);
    }
  }
}

function expectedFiles(platform, version) {
  if (platform === "windows") return ["latest.yml", [`Memento-Setup-${version}.exe`]];
  assert.equal(platform, "mac");
  return ["latest-mac.yml", ["zip", "dmg"].map((ext) => `Memento-${version}-mac-arm64.${ext}`)];
}

export function verifyPackage(dir, platform, version, generate = false) {
  const [manifest, names] = expectedFiles(platform, version);
  assert(lstatSync(dir).isDirectory(), "Expected a package directory");
  function checkFile(file, required = true) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat || required)
      assert(stat?.isFile() && stat.nlink === 1, "Expected an unlinked regular file");
  }
  const read = (name) => {
    const file = join(dir, name);
    checkFile(file);
    return readFileSync(file);
  };
  const doc = load(read(manifest).toString("utf8"));
  assert.equal(doc.version, version);
  assert.equal(doc.path, names[0]);
  assert.deepEqual(doc.files.map((f) => f.url).sort(), [...names].sort());
  const assets = [manifest];
  for (const { url, size, sha512 } of doc.files) {
    const data = read(url);
    assert(data.length > 0);
    assert.equal(size, data.length, `Wrong size for ${url}`);
    assert.equal(
      sha512,
      createHash("sha512").update(data).digest("base64"),
      `Wrong SHA-512 for ${url}`,
    );
    if (url === doc.path) assert.equal(doc.sha512, sha512);
    const map = JSON.parse(
      gunzipSync(read(`${url}.blockmap`), { maxOutputLength: 16 * 1024 * 1024 }),
    );
    assert.equal(map.version, "2");
    assert.equal(map.files.length, 1);
    const [file] = map.files;
    assert.equal(file.name, "file");
    assert.equal(file.offset, 0);
    assert.equal(file.sizes.length, file.checksums.length);
    assert(file.sizes.every((n) => Number.isSafeInteger(n) && n > 0));
    assert.equal(
      file.sizes.reduce((a, b) => a + b, 0),
      size,
    );
    // electron-builder’s v2 map stores a base64-encoded BLAKE2b-144 for each
    // consecutive block. Equal lengths alone do not make a differential update safe.
    let offset = 0;
    for (const [index, length] of file.sizes.entries()) {
      const block = data.subarray(offset, offset + length);
      assert.equal(
        Buffer.from(blake2b(block, { dkLen: 18 })).toString("base64"),
        file.checksums[index],
        `Wrong block checksum for ${url} at ${offset}`,
      );
      offset += length;
    }
    const digest = createHash("sha256").update(data).digest("hex");
    const line = `${digest}  ${url}\n`;
    if (generate) {
      const dest = join(dir, `${url}.sha256`);
      checkFile(dest, false);
      const tmp = `${dest}.${randomUUID()}.tmp`;
      try {
        writeFileSync(tmp, line, { flag: "wx", flush: true });
        renameSync(tmp, dest);
      } finally {
        rmSync(tmp, { force: true });
      }
    }
    assert.equal(read(`${url}.sha256`).toString("ascii"), line);
    assets.push(url, `${url}.sha256`, `${url}.blockmap`);
  }
  return assets;
}

if (import.meta.main) {
  const [command, dir = "apps/desktop/release", output] = process.argv.slice(2);
  const { version } = JSON.parse(readFileSync("apps/desktop/package.json", "utf8"));
  if (command === "candidate") {
    checkCandidate(
      version,
      process.env.GITHUB_REF_NAME,
      readFileSync("CHANGELOG.md", "utf8"),
      readFileSync(dir, "utf8").trim().split(/\s+/),
    );
  } else if (command === "combined") {
    const assets = ["windows", "mac"].flatMap((platform) => verifyPackage(dir, platform, version));
    assert.deepEqual(readdirSync(dir).sort(), assets.sort(), "Unexpected release contents");
  } else {
    const assets = verifyPackage(dir, command, version, true);
    mkdirSync(output);
    for (const name of assets) copyFileSync(join(dir, name), join(output, name));
    verifyPackage(output, command, version);
  }
  console.log(`Verified ${command} for Memento ${version}`);
}
