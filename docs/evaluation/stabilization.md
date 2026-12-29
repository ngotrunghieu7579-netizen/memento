# Retrieval, maintenance and responsiveness

Measured on 26–28 December 2026 UTC using isolated, synthetic data and the stabilization changes based on `06efe6f`. The shipped app has different code. These results explain why both passage options remain off by default. They do not measure an external model's accuracy or a person's time spent on reviews.

## Reproduce the measurements

Start with the [local verification sequence](../development.md#local-verification). Use Node 24, the pnpm version pinned in the root package and a fresh absolute model cache. The initial fetch uses the public model host. Inference uses the local model. On a Mac the following commands run the larger benchmark.

```sh
export KEPLER_PASSAGE_TEST_MODELS="$(mktemp -d)"
node scripts/ci/retrieval-model.mjs "$KEPLER_PASSAGE_TEST_MODELS"
MEMENTO_BENCHMARK_NOTES=5000 pnpm test:stress
unset KEPLER_PASSAGE_TEST_MODELS
pnpm test:audit
```

On Windows set the two environment variables in the same shell with PowerShell's `$env:` syntax. Use an absolute path for the cache. With the cache variable unset the retrieval test measures the keyword fallback only. Run these tasks sequentially. Results go into `packages/backend/benchmark-results` and `apps/desktop/benchmark-results`. Record the hardware, workload and other active processes when comparing runs.

## Repeat measurements on 27 December

The initial measurements below are retained for comparison. The repeat used Node 24.24.0, pnpm 12.25.1 and the same pinned multilingual model. The Windows guest had six virtual CPUs and 8 GiB of RAM and ran x64 processes on Windows 11 Arm. It shared the Mac host with other checks. Measure native Windows separately before setting a performance budget.

| Repeat workload | Mac ARM64 | Windows in UTM |
| --- | ---: | ---: |
| Completed writes / queued embedding jobs | 2,500 / 2,500 | 2,500 / 2,500 |
| Elapsed time across nine clients and the desktop host | 7.90 s | 51.51 s |
| Write p95 / longest write | 76.48 / 468.21 ms | 450.90 / 2,045.07 ms |
| Median scan of 120 unchanged sessions | 4.75 ms | 16.13 ms |
| Backup / restore of the 5,000-note library | 1,606 / 1,532 ms | 3,756 / 5,774 ms |
| Longest timer gap while backing up | 130 ms | 286 ms |
| External file hashes verified | 312 / 312 | 312 / 312 |
| Launch to 30 populated projects, development / packaged test copy | 711 / 709 ms | 880 / 747 ms |
| Search p95 over 30 queries, development / packaged test copy | 200 / 198 ms | 292 / 286 ms |
| Scroll frame p95 over 600 intervals, development / packaged test copy | 9.0 / 9.6 ms | 16.7 / 16.8 ms |

These are paired observations from the first completed development and packaged runs on 27 December. The [packaged tests](../development.md#check-the-packaged-desktop-without-showing-windows) use an instrumented copy. Startup excludes test data preparation. The timings depend on other activity and the guest's emulation overhead. They do not establish an advantage for either build.

Both platforms indexed 10,055 entries. Top-five hits remained 17 of 24 for keyword search, 18 for whole notes and 20 for passages. Passage candidates still missed six of 12 conflicts and included seven compatible pairs on Mac and six on Windows. The maintenance simulation reversed all four applied decisions on each system. Repeating the same examples tests reproducibility. It adds no independent evidence of model accuracy.

A fresh Windows boot retained all 2,500 writes and jobs in 41.97 seconds. Write p95 was 240 ms, but the longest request took 4.62 seconds. The median scan of 120 unchanged sessions took 13.32 ms. Saving and restoring took 3,945 and 5,742 ms with all 312 file hashes verified. The longest observed timer gap during backup was 524 ms. The occasional long request and variable pauses still warrant checking on native Windows. All 10,055 entries indexed and the retrieval and conflict counts were unchanged.

A later run verified the new cleanup procedure on a copy of the Mac ZIP. It reached the populated projects screen in 623 ms. Search p95 over 30 requests was 192 ms, and the 95th percentile of 600 scroll frame intervals was 9.1 ms. The full audit exited normally and left no temporary application copies.

The complete Windows run on 28 December retained all 2,500 writes and jobs in 50.06 seconds. Write p95 was 393 ms and the longest request took 3.22 seconds. The median scan of 120 unchanged sessions took 14.33 ms. Saving and restoring took 4,225 and 4,616 ms with all 312 file hashes verified, and the longest timer gap during backup was 394 ms. All 10,055 entries indexed in 149.3 seconds. Retrieval, conflict and compatible counts were unchanged. The development and packaged audits reached the populated projects in 955 and 943 ms. Search p95 over 30 requests was 292 and 283 ms, and scroll frame p95 was 16.8 and 16.7 ms.

## Search

The [24 labelled examples](../../packages/backend/test/fixtures/retrieval-held-out.ts) were written separately from the older examples and frozen before scoring. Each query has one intended result. There are five exact names, paths or filenames. Other cases include paraphrases, exceptions, negative wording, two facts in the same sentence and multiple languages. Sixteen targets have a long unrelated introduction. The [test](../../packages/backend/test/retrieval.benchmark.ts) adds 5,000 background records and separate records for out-of-project, archived and superseded content. It checks project scope, versions, duplicate hits and stale edits. Retire this set for tuning purposes and write another blind set before making a rollout decision.

The Mac ran macOS 27.3.1 on an Apple M5 Pro with 15 CPU cores and 24 GiB of RAM. Windows 11 build 26100 ran in a disposable UTM guest with six virtual CPUs and 8 GiB of RAM on the same Mac. Windows ran x64 Node on Arm. Both machines were active during testing. The Windows timings include emulation and should not be used to predict native Windows x64 performance. These are individual runs, with no attempt to control operating-system cache state or normalize other machine load.

Both systems indexed all 10,055 jobs with zero failures. This took 39.9 seconds on Mac and 182.9 seconds in the Windows guest. The model was `Xenova/paraphrase-multilingual-MiniLM-L12-v2` at revision `2c4055b12046f11709e9df2c122e59ffbdc2f900`. Timings measure single queries after indexing. Reciprocal rank gives a miss zero and a hit at rank *r* a score of 1/*r*.

| Platform | Search path | First result | Within five | Exact misses | Mean reciprocal rank at five | Median | p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mac | Keyword fallback | 15/24 | 17/24 | 0 | 0.656 | 0.69 ms | 3.77 ms |
| Mac | Whole note | 10/24 | 18/24 | 0 | 0.583 | 5.34 ms | 8.91 ms |
| Mac | Experimental passages | 18/24 | 20/24 | 0 | 0.792 | 49.64 ms | 54.30 ms |
| Windows VM | Keyword fallback | 15/24 | 17/24 | 0 | 0.656 | 2.18 ms | 9.45 ms |
| Windows VM | Whole note | 9/24 | 18/24 | 0 | 0.563 | 30.03 ms | 56.16 ms |
| Windows VM | Experimental passages | 17/24 | 20/24 | 0 | 0.771 | 652.67 ms | 732.62 ms |

Passage search missed `two-facts`, `two-properties`, `pref` and `weekend`. The gain in top-five hits comes with substantially higher latency. Other returned items are unlabelled. Counting each as an incorrect result would overstate the false positive rate.

## Conflict candidates

Each query also has a later claim. The test asks whether the later claim can retrieve the original as a comparison candidate. Twelve pairs conflict and twelve are compatible. No provider judged the pairs.

| Platform | Candidate path | Conflicts found | Conflicts missed | Compatible pairs included | Comparisons | Estimated first-pass input tokens | Candidate p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mac | Whole note | 4/12 | 8 | 3/12 | 201 | 9,966 | 29.08 ms |
| Mac | With passages | 6/12 | 6 | 7/12 | 207 | 13,031 | 36.00 ms |
| Windows VM | Whole note | 4/12 | 8 | 3/12 | 198 | 9,822 | 83.71 ms |
| Windows VM | With passages | 6/12 | 6 | 6/12 | 203 | 12,371 | 208.62 ms |

Both paths missed `two-facts`, `analogue`, `two-properties`, `threshold`, `jurisdiction` and `weekend`. Passages recovered `distance` and `exception-negated`. Neither path filled all 28 slots or trimmed a request. A [separate regression](../../packages/backend/test/passages.test.ts) checks that passage matches cannot displace existing choices when all 28 slots are occupied. The first ranks and total candidate counts differed across systems. The cause of those small ranking differences has not been isolated. Retrieving a compatible note costs a comparison. It becomes a false alarm only if judged incorrectly. The input estimate divides prompt characters by four. It excludes verification, retries, output and billing overhead.

**Decision.** Leave `KEPLER_FACT_SEARCH` and `KEPLER_FACT_MAINTENANCE` unset. Both runs missed six conflicts with passages enabled. Compatible candidates increased by four on Mac and three in the Windows VM. Estimated first-pass input rose by 31% on Mac and 26% in the VM. [Issue 67](https://github.com/ngotrunghieu7579-netizen/memento/issues/67) also requires a consented, budgeted comparison over at least seven ordinary days, with actual errors, usage, review counts and human review time. Never use private notes or provider outputs in the public report.

## Automatic changes and synthesis

The [maintenance benchmark](../../packages/backend/test/maintenance.benchmark.ts) passes synthetic decisions through the real policy and storage code. Of 21 labelled cases, four qualified for automatic retirement and 17 stayed for review. There were zero wrong retirements and zero missed eligible transitions in this set. All four changes were undone. The [fixtures](../../packages/backend/test/fixtures/maintenance-held-out.ts) include incorrect suggestions. The separate synthesis check classified twelve statements as expected, excluded four inactive records, grouped a duplicate and retained evidence for a failed approach. These are deterministic regression checks with zero provider calls. They cannot establish provider accuracy, justify enabling AI or predict the volume of real user reviews.

### Input token replay

An independent offline replay compares the request builder at `61f0bfa` with the current builder on the same unordered pairs. Use a checkout with that commit and Python 3.10+ with `tiktoken==0.14.0` and its `o200k_base` vocabulary. No workspace access is needed.

```sh
node scripts/measure-maintenance.mjs | python3 scripts/count-maintenance-tokens.py
```

| Request order | Pairs | Earlier input tokens | Current input tokens |
| --- | ---: | ---: | ---: |
| One edit | 11 | 1,429 | 1,388 |
| Interleaved | 528 | 50,422 | 24,605 |
| Sequential | 528 | 21,293 | 24,605 |
| Disjoint | 48 | 13,632 | 12,324 |
| Combined | 1,115 | 86,776 | 62,922 |

The combined saving was 27.5%. Sequential traffic used 15.6% more tokens. This replay is separate from the passage experiment. It counts synthetic input strings with a real tokenizer. It cannot predict a specific provider's bill.

## Background work

- The Windows summary progress query exceeded its existing two-second test limit. Its plan repeatedly scanned jobs by session. An indexed join on the text session ID and a membership check for captures removed that scan. An isolated Mac query over 5,000 summary jobs went from 548 ms to 4.6 ms. With another 5,000 capture jobs it took 8.6 ms. The Windows test still uses the original limit.
- Five sweeps over 120 unchanged synthetic Codex transcripts totalling 46,283,280 bytes went from 35.1 to 4.6 ms median on Mac. CPU time across those sweeps fell from 188 to 28 ms. The [sweep benchmark](../../packages/backend/test/sweep.benchmark.ts) checks that new changes are still captured. File metadata is a fast path. Files externally modified while preserving the original size and timestamp may require a rescan.
- [Client contention](../../packages/backend/test/mcp-concurrency.test.ts) uses nine real stdio processes with simulated client identities and the desktop host against one SQLite workspace. It checks 2,500 writes and background jobs, provenance, a concurrent backup and reconnection after termination. The worker's embedding handler is simulated here. The separate retrieval benchmark exercises actual CPU inference.

### Concurrent work and repeated scans

The nine-client workload also sent writes through the desktop host. The timings cover successful writes in the overlapping workload. They include time spent waiting for competing writers. The CPU column for the sweeps sums user and system process time over five scans. Each scan visited 120 rollouts totalling 46,283,280 bytes. Both systems scheduled zero captures for unchanged files and one for the appended turn.

| Platform | Writes / embedding jobs | Total time | Write median | Write p95 | Longest write | Sweep median | Sweep CPU |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Mac | 2,500 / 2,500 | 8.76 s | 12.76 ms | 80.03 ms | 590.91 ms | 4.02 ms | 22.84 ms |
| Windows VM | 2,500 / 2,500 | 51.48 s | 84.87 ms | 442.31 ms | 4,614.28 ms | 15.98 ms | 93 ms |

No writes or jobs were missing after the workload. The longest Windows request took 4.61 seconds while the p95 was 442 ms. That is end-to-end request time and includes work outside SQLite. Contention remains a risk on slow systems. Timing varies with other work. For example, the previous Windows run measured 1,470 ms at p95 for passage search. The table reports a single full-size run with the same held-out labels on both machines.

### Full backup and restore

The [capacity benchmark](../../packages/backend/test/workspace-capacity.benchmark.ts) creates 5,000 searchable notes and 118,887,746 bytes in 40 project documents, 256 transcript copies and 16 managed one-MiB attachments. Besides those files the SQLite library is about 9.6 MB. The test restores the backup in another directory, verifies SQLite and search, then compares all 312 file digests. Both systems passed. The timer gap measures how long the backend's 10 ms observer went without running while saving. The CPU measurement sums process user and system time during backup.

| Platform | Save before | Longest timer gap before | Save after | Longest timer gap after | CPU during save | Restore after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mac | 1,769 ms | 1,619 ms | 1,676 ms | 127 ms | 861 ms | 1,509 ms |
| Windows VM | 3,673 ms | 3,383 ms | 3,220 ms | 267 ms | 1,562 ms | 5,336 ms |

The original implementation copied and checked every file in a single turn of the event loop. The updated backup yields between files and checks again for permanent deletions before publishing. The main gain is the opportunity to serve other work. A single very large file can still block the backend. Restore checks are synchronous. Restoring took 4,610 ms in the initial Windows measurement, so this run does not demonstrate a restore speedup.

## Desktop rendering and search

The [desktop workload](../../apps/desktop/test/audit/space-perf.spec.ts) opened an isolated 820 × 560 window with 5,000 synthetic memories across 30 projects. Startup ends when the 30 project controls and last project entry are present. It excludes data seeding. The test scrolls the project list for 600 animation intervals and opens search 30 times, filling a different title each time. Search timing starts in the focused field and ends when the expected result appears. These timings include the renderer's input delay.

| Measurement | Mac Arm64 | Windows x64 under UTM |
| --- | ---: | ---: |
| App launch to populated projects | 584 ms | 817 ms |
| Scroll frame interval, median / p95 | 8.3 / 9.6 ms | 16.7 / 16.8 ms |
| Scroll callback including layout, p95 | 0.1 ms | 0.3 ms |
| Search to visible result, median / p95 | 186 / 195 ms | 249 / 295 ms |
| Working set at startup / after scrolling / after 30 searches | 562 / 564 / 653 MiB | 510 / 569 / 695 MiB |
| CPU sample after scrolling / after 30 searches | 1.13% / 2.64% | 6.54% / 8.15% |
| Main page elements at 10 / 20 / 30 searches | 1,289 / 1,289 / 1,289 | 1,281 / 1,281 / 1,281 |

Electron reported five processes on both systems. CPU and working set are sums from Electron's app metrics at those sample points. Shared pages can be counted more than once. The figures exclude other programs such as external clients. The Mac used a separate search window and Windows used one window throughout. The hidden-window setup can affect frame delivery. These results do not predict frame rates on other displays or under native Windows hardware.

### Repeated searches

Two additional 500-search runs opened and dismissed the search surface for different titles. The diagnostic took Chromium heap and DOM readings after forced garbage collection every 50 cycles. Search p95 was 192 ms on the Mac and 285 ms on Windows. The sampled working set from the tenth to the last search went from 621 to 643 MiB on the Mac and from 632 to 616 MiB on Windows. Before the first search and after the last, the renderer heap measured 6.32 and 9.96 MiB on Mac and 5.53 and 8.56 MiB on Windows. Both Mac targets reported the same heap and are counted once. Window counts and main page element counts were stable across the batches. Those counts alone cannot rule out retained objects or native memory leaks.

The follow-up Mac run completed 2,000 distinct searches in 456 seconds. A heap snapshot still contained the first search key at 280 seconds (1,250 searches). It was gone by 338 seconds (1,500 searches). At the final snapshot, 1,307 matching query-key strings remained. This is consistent with eviction after five minutes. The count reflects this workload. A busier workload could retain more queries.

After forced garbage collection, the first renderer target measured 10.89–10.94 MiB across the final 11 samples. All 200 batches reported two windows and 1,289 main page elements. Search took 192 ms at the median and 201 ms at p95. The sampled working set still fluctuated between 367 and 802 MiB. The earlier 1,100-search run ended at shutdown and is excluded from these numbers.

The Windows run on 28 December also completed 2,000 distinct searches, in 1,022 seconds. The first search key was present at 257 seconds (500 searches) and gone at the next snapshot, 637 seconds (1,250 searches). That is consistent with the same five-minute expiry. The final snapshot held 582 query-key strings. After forced garbage collection the renderer heap measured 8.76–8.83 MiB across the last 11 samples, against 5.53 MiB before the first search. All 200 batches reported one window and 1,281 main page elements. Search took 229 ms at the median and 287 ms at p95. The sampled working set ranged from 617 to 784 MiB.

### Desktop backup with active writers

In a separate local exercise, three real stdio server processes used synthetic Claude Code, Claude Desktop and Codex identities. Each submitted 110 records. The test clicked **Back up now** during those writes, ran a worker and drained outstanding jobs with the local embedding model. The Mac snapshot contained 16 complete records and the Windows snapshot contained five. Each included the seeded project document. Both snapshots had coherent versions, sources, full-text matches, foreign keys and SQLite integrity. A snapshot only covers data committed by its cutoff.

Both live libraries ended with all 330 records and 330 vectors. The write and backup stage took 2.08 seconds on the Mac and 19.39 seconds on Windows. The exercises finished in 4.04 and 25.30 seconds respectively, including the final indexing checks. This workload used client simulators, separate from the [real client exercises](../release-readiness.md#clients-and-stored-knowledge).
