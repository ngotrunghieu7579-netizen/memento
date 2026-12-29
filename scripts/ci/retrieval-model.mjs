// Public benchmark fixture only. The runtime verifies these same bytes before inference.
import assert from "node:assert/strict";
import { isAbsolute } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import {
  fetchPinnedModel,
  MODEL_ID,
  MODEL_REVISION,
} from "../../packages/backend/src/embed/download.ts";

const root = process.argv[2];
assert(root && isAbsolute(root), "Specify an absolute, dedicated benchmark cache.");
for (let attempt = 1; ; attempt++) {
  try {
    await fetchPinnedModel(root);
    break;
  } catch (error) {
    if (attempt >= 3) throw error;
    await wait(1000 * attempt);
  }
}
console.log(`Verified ${MODEL_ID} at ${MODEL_REVISION}`);
