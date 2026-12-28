import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { openStore } from "../src/db/open.js";
import { createHost } from "../src/host/host.js";
import { drain } from "../src/jobs/worker.js";
import { ALL_TOOLS } from "../src/mcp/server.js";
import { backupNow } from "../src/ops-app-only/backup.js";
import { KEPLER_JS } from "./cli.js";
import { freshStore } from "./helpers.js";

const sources = [
  ["claude-code", "claude-code"],
  ["claude-ai", "claude-desktop"],
  ["codex-mcp-client", "codex"],
] as const;
async function session(dataDir: string, name: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [KEPLER_JS, "mcp"],
    env: { ...process.env, KEPLER_DATA_DIR: dataDir, KEPLER_CLIENT: "claude-code" } as Record<
      string,
      string
    >,
    stderr: "pipe",
  });
  const client = new Client({ name, version: "1.0.0" });
  try {
    await client.connect(transport);
    return { client, transport };
  } catch (error) {
    await client.close();
    throw error;
  }
}

it("publishes every tool over stdio with a closed schema and refuses unknown arguments without side effects", async () => {
  const store = freshStore();
  const { client } = await session(store.dataDir, "claude-code");
  try {
    const { tools } = await client.listTools();
    expect(new Set(tools.map((t) => t.name)).size).toBe(ALL_TOOLS.length);
    expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort());
    const reference = readFileSync(new URL("../../../docs/mcp.md", import.meta.url), "utf8")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("| `"));
    expect(reference).toHaveLength(tools.length);
    const fields = (names: string[]) =>
      names
        .sort()
        .map((name) => `\`${name}\``)
        .join(", ") || "—";
    for (const tool of tools) {
      const row = reference
        .find((line) => line.startsWith(`| \`${tool.name}\` |`))
        ?.split("|")
        .map((cell) => cell.trim());
      const required = [...(tool.inputSchema.required ?? [])];
      const optional = Object.keys(tool.inputSchema.properties ?? {}).filter(
        (name) => !required.includes(name),
      );
      expect(row?.slice(3, 5), tool.name).toEqual([fields(required), fields(optional)]);
      expect(tool.inputSchema, tool.name).toMatchObject({
        type: "object",
        additionalProperties: false,
      });
      expect(tool.description?.trim().length, tool.name).toBeGreaterThan(10);
      const result = await client.callTool({
        name: tool.name,
        arguments: { unexpectedArgument: "do not write" },
      });
      expect(result.isError, tool.name).toBe(true);
      expect(JSON.stringify(result.content), tool.name).toMatch(/Unknown parameter/);
    }
    for (const table of ["memory", "document", "handoff", "session", "project", "attachment"])
      expect(store.db.prepare(`select count(*) from ${table}`).pluck().get(), table).toBe(0);
  } finally {
    await client.close();
  }
}, 60_000);

it("preserves every concurrent write through MCP, host calls, backup and worker load, then reconnects after process death", async () => {
  const store = freshStore();
  const host = createHost(store);
  const worker = openStore({ dataDir: store.dataDir });
  const peers: Awaited<ReturnType<typeof session>>[] = [];
  const stress = process.env.MEMENTO_STRESS === "1";
  const each = stress ? 250 : 10;
  const runs = stress ? [...sources, ...sources, ...sources] : sources;
  const started = performance.now();
  const elapsed: number[] = [];
  const handled = new Set<string>();
  const handlers = {
    embed_memory: async (_store: typeof store, payload: unknown) => {
      const { memoryId } = payload as { memoryId: string };
      if (handled.has(memoryId)) throw new Error("Repeated job");
      handled.add(memoryId);
      await setImmediate(); // Real queue and leases, simulated embedding without a model.
      return "done" as const;
    },
  };
  try {
    for (const [name] of runs) peers.push(await session(store.dataDir, name));
    const records = new Map<string, string>();
    const write = async (index: number) => {
      const source = runs[index]?.[1] ?? "user";
      for (let i = 0; i < each; i++) {
        const start = performance.now();
        const params = {
          title: `Evidence ${index}-${i}`,
          body: `Concurrent note ${i} in group ${index}.`,
          force: true,
        };
        const peer = peers[index];
        if (peer) {
          const result = await peer.client.callTool({ name: "memory_save", arguments: params });
          expect(result.isError).toBeFalsy();
          const content = result.content as { text: string }[];
          expect(JSON.parse(content[0]?.text ?? "{}")).toMatchObject({
            status: "saved",
            memory: { source, title: params.title },
          });
        } else {
          const response = await host.handle({ id: i + 1, method: "saveMemory", params });
          expect(response).toMatchObject({
            ok: true,
            result: { status: "saved", memory: { source, title: params.title } },
          });
        }
        records.set(params.title, source);
        elapsed.push(performance.now() - start);
        await setImmediate();
      }
    };
    const job = promisify(execFile)(process.execPath, [KEPLER_JS, "worker", "--drain"], {
      env: { ...process.env, KEPLER_DATA_DIR: store.dataDir },
      timeout: 60_000,
    });
    await Promise.all([
      ...Array.from({ length: peers.length + 1 }, (_, i) => write(i)),
      job,
      backupNow(store),
      drain({ store: worker, handlers }),
    ]);
    const lost = peers[0];
    if (!lost?.transport.pid) throw Error("No running MCP process");
    const ended = new Promise<void>((resolve) => {
      lost.client.onclose = () => resolve();
    });
    process.kill(lost.transport.pid, "SIGKILL");
    await ended;
    const replacement = await session(store.dataDir, "claude-code");
    peers.push(replacement);
    const rows = store.db.prepare("select id,title,source from memory order by title").all() as {
      id: string;
      title: string;
      source: string;
    }[];
    expect(rows).toHaveLength((runs.length + 1) * each);
    expect(new Map(rows.map((r) => [r.title, r.source]))).toEqual(records);
    const first = rows[0];
    const readBack = await replacement.client.callTool({
      name: "memory_get",
      arguments: { id: first?.id },
    });
    expect(readBack.isError).toBeFalsy();
    expect(JSON.stringify(readBack.content)).toContain(first?.title);
    const result = await drain({ store: worker, handlers });
    expect(result.failed).toBe(0);
    expect(handled).toEqual(new Set(rows.map((r) => r.id)));
    expect(
      store.db
        .prepare("select count(*) from job where status='failed' or status='running'")
        .pluck()
        .get(),
    ).toBe(0);
    expect(store.db.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(store.db.pragma("foreign_key_check")).toEqual([]);
    if (stress) {
      elapsed.sort((a, b) => a - b);
      const stats = {
        clients: runs.length,
        writes: rows.length,
        totalMs: performance.now() - started,
        medianMs: elapsed[Math.floor(elapsed.length * 0.5)],
        p95Ms: elapsed[Math.floor(elapsed.length * 0.95)],
        maxMs: elapsed.at(-1),
        jobs: handled.size,
      };
      mkdirSync("benchmark-results", { recursive: true });
      writeFileSync(join("benchmark-results", "concurrency.json"), JSON.stringify(stats, null, 2));
      console.log(stats);
    }
  } finally {
    await Promise.allSettled(peers.map(({ client }) => client.close()));
    worker.close();
    host.close();
  }
}, 180_000);
it("bounds refusals and keeps sensitive fragments out of failed calls", async () => {
  const store = freshStore();
  const { client } = await session(store.dataDir, "claude-code");
  const secret = "sk-testFixturePrivateKey012345";
  try {
    for (const [name, args] of [
      ["memory_stats", { ["field".repeat(1500)]: true }],
      ["memory_list", { limit: secret }],
      ["handoff_create", { title: "private", status: secret }],
      ["memory_stats", { [secret]: true }],
      ["long".repeat(2048), {}],
      [
        "memory_stats",
        Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`unknown_${i}`, true])),
      ],
    ] as const) {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError).toBe(true);
      const text = JSON.stringify(response);
      expect(text).not.toContain(secret);
      expect(text.length).toBeLessThan(2048);
    }
    expect((await client.callTool({ name: "memory_stats", arguments: {} })).isError).not.toBe(true);
  } finally {
    await client.close();
  }
});
