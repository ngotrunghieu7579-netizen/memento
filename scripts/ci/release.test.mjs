import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { linkSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { checkCandidate, verifyPackage } from "./release.mjs";

test("blocks a wrong tag, a private update channel, missing notes and regressions against any shipped version", () => {
  const base = "0.1.0-beta-4.1";
  const check = (version, tag = `v${version}`, section = version) =>
    checkCandidate(
      version,
      tag,
      `## ${section} (2026-12-26)\n\n### Fixed\n\n- A fix\n\n## ${base} (2026-12-25)`,
      [`v${base}`],
    );
  assert.throws(() => check("0.1.0-beta.5"), /older/);
  assert.throws(() => check("0.1.1-beta-1"), /channel/);
  assert.throws(() => check("0.1.1", "v0.1.2"), /tag/);
  assert.throws(() => check("0.1.1", "v0.1.1", "0.1.0"), /notes/);
  assert.throws(
    () => checkCandidate("0.1.1", "v0.1.1", "## 0.1.1 (2026-12-26)\n### Fixed\n- Fix", ["v0.1.2"]),
    /older/,
  );
  assert.throws(
    () => checkCandidate("0.1.1", "v0.1.1", "## 0.1.1 (2026-12-26)\n### Fixed\n- Fix", ["v0.1.1"]),
    /already/,
  );
  const good = "## 0.1.1 (2026-12-26)\n### Fixed\n- Fix";
  for (const earlier of [[], [""], ["not-a-version"]])
    assert.throws(() => checkCandidate("0.1.1", "v0.1.1", good, earlier), /history/);
  for (const malformed of [`${good}\n${good}`, good.replace("(2026-12-26)", "(pending)")])
    assert.throws(() => checkCandidate("0.1.1", "v0.1.1", malformed, [`v${base}`]), /notes/);
  check("0.1.1-beta.1");
  check("0.1.0");
});

for (const platform of ["windows", "mac"]) {
  test(`${platform} checks the primary, every asset, its sidecar and block map`, (t) => {
    const dir = mkdtempSync(join(tmpdir(), "memento-release-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const version = "1.0.0";
    const manifest = platform === "mac" ? "latest-mac.yml" : "latest.yml";
    const names =
      platform === "mac"
        ? ["Memento-1.0.0-mac-arm64.zip", "Memento-1.0.0-mac-arm64.dmg"]
        : ["Memento-Setup-1.0.0.exe"];
    const sha512 = createHash("sha512").update("bytes").digest("base64");
    const files = names.map((url) => ({ url, size: 5, sha512 }));
    const save = (change = {}) =>
      writeFileSync(
        join(dir, manifest),
        JSON.stringify({ version, files, path: names[0], sha512, ...change }),
      );
    for (const name of names) {
      writeFileSync(join(dir, name), "bytes");
      writeFileSync(
        join(dir, `${name}.blockmap`),
        gzipSync(
          JSON.stringify({
            version: "2",
            files: [
              { name: "file", offset: 0, sizes: [5], checksums: ["Pwr+W1tYN0oJWugphoqhVuR9"] },
            ],
          }),
        ),
      );
    }
    const verify = (generate = false) => verifyPackage(dir, platform, version, generate);
    save();
    verify(true);
    verify();
    for (const change of [
      { version: "2.0.0" },
      { path: "other" },
      { sha512: "wrong" },
      { files: [...files, files[0]] },
      { files: files.map((f) => ({ ...f, size: 6 })) },
    ]) {
      save(change);
      assert.throws(() => verify());
    }
    save();
    const last = join(dir, names.at(-1));
    writeFileSync(last, "wrong");
    assert.throws(() => verify(true));
    writeFileSync(last, "bytes");
    writeFileSync(`${last}.sha256`, "wrong");
    assert.throws(() => verify());
    verify(true);
    const other = join(dir, "unrelated");
    writeFileSync(other, "keep me");
    unlinkSync(`${last}.sha256`);
    linkSync(other, `${last}.sha256`);
    assert.throws(() => verify(true), /regular file/);
    assert.equal(readFileSync(other, "utf8"), "keep me");
    unlinkSync(`${last}.sha256`);
    verify(true);
    linkSync(last, join(dir, "aliased-asset"));
    assert.throws(() => verify(), /regular file/);
    unlinkSync(join(dir, "aliased-asset"));
    writeFileSync(
      `${last}.blockmap`,
      gzipSync(
        JSON.stringify({
          version: "2",
          files: [{ name: "file", offset: 0, sizes: [5], checksums: ["Awr+W1tYN0oJWugphoqhVuR9"] }],
        }),
      ),
    );
    assert.throws(() => verify(), /block checksum/);
    writeFileSync(`${last}.blockmap`, "wrong");
    assert.throws(() => verify());
  });
}
