// Exercise the provider used by installed betas. Only the HTTP responses are fixtures.
import { readFileSync } from "node:fs";
import type { RequestOptions } from "node:http";
import { NsisUpdater } from "electron-updater";
import type { AppAdapter } from "electron-updater/out/AppAdapter";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider";
import type { ProviderRuntimeOptions } from "electron-updater/out/providers/Provider";
import { describe, expect, it } from "vitest";
import { version } from "../package.json";
import { allowsPrerelease, isHyphenatedBeta } from "../src/shared/updates";

const beta4 = "0.1.0-beta-4";
const patch = "0.1.0-beta-4.1";
const bridge = "0.1.0-beta.4.1";

describe.each(["darwin", "win32"] as const)("GitHub release feed on %s", (platform) => {
  const file = platform === "darwin" ? "Memento.zip" : "Memento.exe";
  const manifest = platform === "darwin" ? "latest-mac.yml" : "latest.yml";

  async function offered(
    current: string,
    candidate: string,
    tag = `v${candidate}`,
    newer: string[] = [],
  ) {
    // The provider and version comparison are shared by MacUpdater and NsisUpdater.
    const updater = new NsisUpdater(null, { version: current } as AppAdapter);
    updater.allowPrerelease = allowsPrerelease(current);
    if (isHyphenatedBeta(current)) updater.channel = "beta";
    updater.allowDowngrade = false;
    const base = "/owner/repo/releases";
    const download = `${base}/download/${tag}`;
    const requests: string[] = [];
    const executor = {
      async request({ path }: RequestOptions) {
        requests.push(path ?? "");
        if (path === `${base}.atom`) {
          const entries = [...newer, tag].map(
            (t) =>
              `<entry><title>Memento</title><link href="https://github.com${base}/tag/${t}"/><content>Notes</content></entry>`,
          );
          return `<feed>${entries.join("")}</feed>`;
        }
        if (path === `${base}/latest`) return JSON.stringify({ tag_name: tag });
        // GitHubProvider falls back from beta*.yml to the published latest*.yml.
        if (path !== `${download}/${manifest}`) throw new Error(`Missing: ${path}`);
        return JSON.stringify({ version: candidate, path: file, sha512: "test" });
      },
    };
    const provider = new GitHubProvider(
      { provider: "github", owner: "owner", repo: "repo" },
      updater,
      {
        platform,
        executor: executor as ProviderRuntimeOptions["executor"],
        isUseMultipleRangeRequest: false,
      },
    );
    const info = await provider.getLatestVersion();
    expect(requests.includes(`${base}/latest`)).toBe(!allowsPrerelease(current));
    expect(
      requests.some((path) => newer.some((other) => path.startsWith(`${base}/download/${other}/`))),
    ).toBe(false);
    expect(provider.resolveFiles(info)[0]?.url.pathname).toBe(`${download}/${file}`);
    // Exercise the same private comparison as checkForUpdates without starting a download.
    // biome-ignore lint/complexity/useLiteralKeys: private method in electron-updater
    return updater["isUpdateAvailable"](info);
  }

  it("finds the compatibility release once and skips the original custom channel", async () => {
    await expect(offered(beta4, patch)).rejects.toMatchObject({
      code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS",
    });
    expect(await offered(beta4, patch, bridge)).toBe(true);
    expect(await offered(patch, patch, bridge)).toBe(false);
  });

  it("needs a higher base version when moving from hyphens to dots", async () => {
    expect(await offered(patch, "0.1.0-beta.5")).toBe(false);
    expect(await offered(patch, "0.1.1-beta.1")).toBe(true);
  });

  it("uses the latest stable release when a newer beta leads the feed", async () => {
    const previews = ["v0.3.0-beta.1", "v0.2.1-alpha.3"];
    expect(await offered("0.1.0", "0.2.0", "v0.2.0", previews)).toBe(true);
    expect(await offered("0.2.0", "0.2.0", "v0.2.0", previews)).toBe(false);
    expect(await offered("0.2.1", "0.2.0", "v0.2.0", previews)).toBe(false);
  });

  it("moves both shipped and standard betas to stable while skipping alpha and private channels", async () => {
    for (const installed of [beta4, patch, "0.1.1-beta.1"]) {
      expect(
        await offered(installed, "0.2.0", "v0.2.0", ["v0.3.0-alpha.1", "v0.3.0-internal.1"]),
      ).toBe(true);
    }
    expect(await offered("0.1.1-beta.9", "0.1.1-beta.10")).toBe(true);
    expect(await offered("0.1.1-beta.10", "0.1.1-beta.9")).toBe(false);
  });

  it("offers the desktop package to the previous beta before release", async () => {
    const notes = readFileSync(new URL("../../../CHANGELOG.md", import.meta.url), "utf8");
    const versions = Array.from(notes.matchAll(/^## (\d+\.\d+\.\d+\S*) /gm), (m) => m[1]);
    const previous = versions[0] === version ? versions[1] : versions[0];
    if (!previous) throw new Error("Missing previous release in CHANGELOG.md");
    expect(await offered(previous, version, version === patch ? bridge : undefined)).toBe(true);
  });
});
