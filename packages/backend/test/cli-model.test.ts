import { createHash } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runModelCommand } from "../src/embed/cli.js";
import {
  downloadModel,
  modelDir,
  modelFilesDir,
  removeModelFiles,
  verifyModel,
  verifyModelAsync,
  writeModelManifest,
} from "../src/embed/model.js";
import { runKepler } from "./cli.js";
import { freshDataDir } from "./helpers.js";

describe("kepler model download", () => {
  it("without --yes on a non-TTY stdin exits 1 and says how to proceed", () => {
    const r = runKepler(["model", "download"], { dataDir: freshDataDir() });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("Run with --yes to download without asking.");
  });
});

/** The three files the model needs, with real-looking content (the fake download writes the same). */
function writeModel(dataDir: string, onnx = "onnx-weights ".repeat(5000)): string {
  const dir = modelFilesDir(dataDir);
  mkdirSync(join(dir, "onnx"), { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ model_type: "bert" }));
  writeFileSync(join(dir, "tokenizer.json"), JSON.stringify({ version: "1.0" }));
  writeFileSync(join(dir, "onnx", "model_quantized.onnx"), onnx);
  return join(dir, "onnx", "model_quantized.onnx");
}

function run(dataDir: string, args: string[], download: (dir: string) => Promise<unknown>) {
  const out: string[] = [];
  const err: string[] = [];
  const workers: string[] = [];
  const code = runModelCommand("download", args, {
    dataDir,
    download,
    startWorker: (script) => workers.push(script),
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { code, out, err, workers };
}

describe("verifyModel", () => {
  it("says missing for no files, and for a model with a file absent", () => {
    const dir = freshDataDir();
    expect(verifyModel(dir)).toBe("missing");
    writeModel(dir);
    writeModelManifest(dir);
    expect(verifyModel(dir)).toBe("ok");
    writeFileSync(join(modelFilesDir(dir), "tokenizer.json"), "{}");
    expect(verifyModel(dir)).toBe("corrupt"); // changed after the manifest
  });

  it("rejects manifest entries outside the cache even when their hashes match", async () => {
    const dir = freshDataDir();
    writeModel(dir);
    writeModelManifest(dir);
    const file = join(modelFilesDir(dir), "kepler-manifest.json");
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(join(modelFilesDir(dir), "..", "unrelated"), "unrelated");
    manifest.files["../unrelated"] = {
      size: 9,
      sha256: createHash("sha256").update("unrelated").digest("hex"),
    };
    writeFileSync(file, JSON.stringify(manifest));
    expect(verifyModel(dir)).toBe("corrupt");
    expect(await verifyModelAsync(dir)).toBe("corrupt");
  });

  it("model replacement cannot delete another folder's cache through a junction", async () => {
    const dir = freshDataDir();
    const other = freshDataDir();
    const file = writeModel(other);
    symlinkSync(modelDir(other), modelDir(dir), "junction");
    expect(() => removeModelFiles(dir)).toThrow(/link/i);
    expect(statSync(file).size).toBeGreaterThan(0);
    expect(verifyModel(dir)).toBe("corrupt");
    expect(await verifyModelAsync(dir)).toBe("corrupt");
  });

  it("a truncated or changed model file is corrupt", () => {
    const dir = freshDataDir();
    const onnx = writeModel(dir);
    writeModelManifest(dir);
    truncateSync(onnx, statSync(onnx).size - 10);
    expect(verifyModel(dir)).toBe("corrupt");
  });

  it("a changed file of the same size is corrupt too (the hash, not only the size)", () => {
    const dir = freshDataDir();
    const onnx = writeModel(dir);
    writeModelManifest(dir);
    const bytes = readFileSync(onnx);
    bytes[100] = (bytes[100] as number) ^ 0xff;
    writeFileSync(onnx, bytes);
    expect(verifyModel(dir)).toBe("corrupt");
  });

  it("without a manifest (an older download) it passes unless a file is empty or unreadable", () => {
    const dir = freshDataDir();
    const onnx = writeModel(dir);
    expect(verifyModel(dir)).toBe("ok");
    truncateSync(onnx, 0);
    expect(verifyModel(dir)).toBe("corrupt");
    writeModel(dir);
    writeFileSync(join(modelFilesDir(dir), "config.json"), '{"cut off');
    expect(verifyModel(dir)).toBe("corrupt");
  });
});

describe("kepler model download --force", () => {
  /** What the real download leaves behind, here without the network. */
  const fakeDownload = async (dir: string) => {
    writeModel(dir);
    writeModelManifest(dir);
  };

  it("does not claim a download succeeded when it produced no model", async () => {
    const result = run(freshDataDir(), ["--yes"], async () => {});
    expect(await result.code).toBe(1);
    expect(result.workers).toEqual([]);
  });

  it("a truncated model file is corrupt, and download --force replaces it", async () => {
    const dir = freshDataDir();
    const onnx = writeModel(dir);
    writeModelManifest(dir);
    truncateSync(onnx, statSync(onnx).size - 10);
    expect(verifyModel(dir)).toBe("corrupt");

    // Without --force it refuses and says what to do, and downloads nothing.
    let downloads = 0;
    const counting = async (d: string) => {
      downloads++;
      await fakeDownload(d);
    };
    const refused = run(dir, ["--yes"], counting);
    expect(await refused.code).toBe(1);
    expect(refused.err.join("")).toContain("--force");
    expect(downloads).toBe(0);
    expect(verifyModel(dir)).toBe("corrupt");

    const forced = run(dir, ["--yes", "--force"], counting);
    expect(await forced.code).toBe(0);
    expect(downloads).toBe(1);
    expect(verifyModel(dir)).toBe("ok");
    expect(forced.workers).toHaveLength(1); // waiting embed jobs are started
  });

  it("removes only the model's own folder before downloading", async () => {
    const dir = freshDataDir();
    writeModel(dir);
    writeModelManifest(dir);
    const keep = join(dir, "models", "other-model.txt");
    writeFileSync(keep, "stay");
    writeFileSync(join(modelFilesDir(dir), "stale-extra-file.bin"), "old");
    await run(dir, ["--yes", "--force"], fakeDownload).code;
    expect(readFileSync(keep, "utf8")).toBe("stay");
    expect(() => statSync(join(modelFilesDir(dir), "stale-extra-file.bin"))).toThrow();
  });

  it("a good model without --force says it is already downloaded", async () => {
    const dir = freshDataDir();
    writeModel(dir);
    writeModelManifest(dir);
    const r = run(dir, ["--yes"], async () => {
      throw new Error("must not download");
    });
    expect(await r.code).toBe(0);
    expect(r.out.join("")).toContain("already downloaded");
  });

  it("a download that leaves bad files exits 1", async () => {
    const dir = freshDataDir();
    const r = run(dir, ["--yes"], async (d) => {
      writeModel(d, ""); // an empty .onnx
    });
    expect(await r.code).toBe(1);
    expect(r.err.join("")).toContain("do not check out");
  });

  it("status says damaged, present or not downloaded", async () => {
    const dir = freshDataDir();
    const status = async () => {
      const out: string[] = [];
      await runModelCommand("status", [], { dataDir: dir, out: (t) => out.push(t) });
      return out.join("");
    };
    expect(await status()).toContain("not downloaded");
    const onnx = writeModel(dir);
    writeModelManifest(dir);
    expect(await status()).toContain("present");
    truncateSync(onnx, 5);
    expect(await status()).toContain("damaged");
  });
});

describe("pinned model installation", () => {
  it.each([672, 673, 674])(
    "never publishes a missing, substituted or overlong download of %i bytes",
    async (size) => {
      const dir = freshDataDir();
      const network = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response(new Uint8Array(size)));
      try {
        await expect(downloadModel(dir)).rejects.toThrow(/size or checksum/);
        expect(network).toHaveBeenCalledOnce();
        expect(network.mock.calls[0]?.[0]).toMatch(
          /^https:\/\/huggingface\.co\/Xenova\/paraphrase-multilingual-MiniLM-L12-v2\/resolve\/[a-f0-9]{40}\/config\.json/,
        );
        expect(verifyModel(dir)).toBe("corrupt");
        expect(readdirSync(modelFilesDir(dir)).sort()).toEqual(["kepler-downloading", "onnx"]);
      } finally {
        network.mockRestore();
      }
    },
  );

  it("aborts a transfer cleanly without a manifest or published model", async () => {
    const dir = freshDataDir();
    const cancel = new AbortController();
    const network = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(new Uint8Array(32)));
    try {
      await expect(
        downloadModel(dir, { signal: cancel.signal, onProgress: () => cancel.abort() }),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(network).toHaveBeenCalledOnce();
      expect(verifyModel(dir)).toBe("corrupt");
      expect(readdirSync(modelFilesDir(dir)).sort()).toEqual(["kepler-downloading", "onnx"]);
    } finally {
      network.mockRestore();
    }
  });
});
