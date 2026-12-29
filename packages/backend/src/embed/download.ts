// Both the installer and the offline evaluation use these same public, immutable files.
// Keep this module dependency-free so Node 24 can also import it directly in CI.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

export const MODEL_ID = "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
export const MODEL_REVISION = "2c4055b12046f11709e9df2c122e59ffbdc2f900";
export const MODEL_FILES = {
  "config.json": {
    size: 673,
    sha256: "05b570bff786faa5c4604152aa16f19f77ed6dfc31e47dd0f3dd987078693ac7",
  },
  "tokenizer_config.json": {
    size: 496,
    sha256: "3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2",
  },
  "tokenizer.json": {
    size: 17082913,
    sha256: "b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441",
  },
  "onnx/model_quantized.onnx": {
    size: 118308126,
    sha256: "66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc",
  },
};

interface TransferOptions {
  signal?: AbortSignal;
  onProgress?: (progress: { loaded: number; total: number }) => void;
}

const integrity = () =>
  new Error("The downloaded search model does not match the expected size or checksum.");

async function verify(path: string, expected: { size: number; sha256: string }) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size !== expected.size) throw integrity();
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== expected.sha256) throw integrity();
}

/** Publish a file only after checking the bytes written to disk. A failure leaves
 * any completed files available for retry, without publishing a manifest. */
export async function fetchPinnedModel(root: string, options: TransferOptions = {}) {
  options.signal?.throwIfAborted();
  const dir = join(root, MODEL_ID);
  for (const path of [root, join(root, "Xenova"), dir, join(dir, "onnx")]) {
    await mkdir(path, { recursive: true, mode: 0o700 });
    if (!(await lstat(path)).isDirectory())
      throw new Error("Use a search model folder without links.");
  }
  const total = Object.values(MODEL_FILES).reduce((sum, f) => sum + f.size, 0);
  let loaded = 0;
  for (const [name, file] of Object.entries(MODEL_FILES)) {
    options.signal?.throwIfAborted();
    const path = join(dir, name);
    try {
      await verify(path, file);
      loaded += file.size;
      options.onProgress?.({ loaded, total });
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const temp = `${path}.${randomUUID()}.tmp`;
    const timeout = AbortSignal.timeout(240000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const url = `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${name}?download=true`;
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`The search model download failed (HTTP ${response.status}).`);
    }
    // Open before starting the pipeline so even a first-chunk failure cannot
    // race cleanup and leave a newly-created file behind.
    const handle = await open(temp, "wx", 0o600);
    try {
      let bytes = 0;
      await pipeline(
        response.body,
        async function* limit(chunks: AsyncIterable<Uint8Array>) {
          for await (const data of chunks) {
            bytes += data.byteLength;
            if (bytes > file.size) throw integrity();
            options.onProgress?.({ loaded: loaded + bytes, total });
            yield data;
          }
        },
        handle.createWriteStream({ flush: true }),
        { signal },
      );
      await verify(temp, file);
      signal.throwIfAborted();
      await rename(temp, path);
      loaded += file.size;
    } finally {
      await handle.close();
      await rm(temp, { force: true });
    }
  }
  options.signal?.throwIfAborted();
  const manifest = join(dir, "kepler-manifest.json");
  const stage = `${manifest}.${randomUUID()}.tmp`;
  try {
    await writeFile(stage, JSON.stringify({ revision: MODEL_REVISION, files: MODEL_FILES }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    await rename(stage, manifest);
  } finally {
    await rm(stage, { force: true });
  }
  return total;
}
