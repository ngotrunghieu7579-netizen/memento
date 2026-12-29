// The anonymous daily usage count (main/usage-ping.ts), with fetch replaced: nothing here reaches
// the website.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  markUsageOfferSeen,
  readUsagePing,
  usageChoiceDue,
  writeUsagePing,
} from "../src/main/settings";
import { createUsagePing, PING_URL, pingOs, startUsagePing, utcDay } from "../src/main/usage-ping";

const fresh = () => mkdtempSync(join(tmpdir(), "kepler-ping-"));
const config = (dir: string) => JSON.parse(readFileSync(join(dir, "config.json"), "utf8"));

function setup({
  enabled = true,
  platform = "win32",
  answer = async () => new Response(null, { status: 204 }),
}: {
  enabled?: boolean;
  platform?: string;
  answer?: () => Promise<Response>;
} = {}) {
  const dir = fresh();
  if (enabled) writeUsagePing(dir, true);
  let clock = new Date(Date.UTC(2026, 11, 12, 9, 0));
  const fetch = vi.fn(answer);
  const ping = createUsagePing({
    dataDir: dir,
    version: "0.1.0-beta.3",
    platform,
    fetch: fetch as unknown as typeof globalThis.fetch,
    now: () => clock,
  });
  return {
    dir,
    fetch,
    ping,
    setTime: (d: Date) => {
      clock = d;
    },
  };
}

describe("the usage count setting", () => {
  it("is off by default, and a broken value counts as off", () => {
    const dir = fresh();
    expect(readUsagePing(dir)).toEqual({ enabled: false, lastSent: null });
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ usagePing: "yes", usagePingLastSent: 7 }),
    );
    expect(readUsagePing(dir)).toEqual({ enabled: false, lastSent: null });
  });

  it("is saved in config.json and keeps the other keys", () => {
    const dir = fresh();
    writeFileSync(join(dir, "config.json"), JSON.stringify({ graphicsQuality: "low" }));
    writeUsagePing(dir, true);
    expect(readUsagePing(dir).enabled).toBe(true);
    expect(config(dir)).toMatchObject({ graphicsQuality: "low", usagePing: true });
  });
});

describe("the usage count", () => {
  it("requires a fresh decision for legacy opt-ins and respects refusals", async () => {
    const { dir, ping, fetch } = setup({ enabled: false });
    for (const usagePing of [true, false, "invalid", undefined]) {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ usagePing, firstRunDone: true }));
      expect(usageChoiceDue(dir)).toBe(usagePing === true || usagePing === undefined);
      expect(await ping.tick()).toBe(false);
    }
    markUsageOfferSeen(dir);
    expect(usageChoiceDue(dir)).toBe(false);
    expect(await ping.tick()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    writeUsagePing(dir, true);
    expect(usageChoiceDue(dir)).toBe(false);
    expect(await ping.tick()).toBe(true);
    expect(
      JSON.parse((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)
        .install,
    ).toBe("existing");
  });

  it("retries 503, counts UTC weeks from Monday and months independently, and respects withdrawal", async () => {
    const { dir, ping, fetch, setTime } = setup();
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await ping.tick()).toBe(false);
    for (const [date, week, month] of [
      ["2026-12-31", true, true],
      ["2027-01-01", false, true],
      ["2027-01-04", true, false],
      ["2027-01-05", false, false],
    ] as const) {
      setTime(new Date(date));
      expect(await ping.tick()).toBe(true);
      const body = JSON.parse(
        (fetch.mock.calls.at(-1) as unknown as [string, RequestInit])[1].body as string,
      );
      expect(body).toMatchObject({ week, month });
      expect(body.install).toBe(date === "2026-12-31" ? "new" : undefined);
    }
    writeUsagePing(dir, false);
    setTime(new Date("2027-01-06"));
    expect(await ping.tick()).toBe(false);
    expect(usageChoiceDue(dir)).toBe(false);
  });

  it("does not duplicate a legacy report on migration", async () => {
    const { dir, ping, setTime } = setup({ enabled: false });
    const today = new Date();
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({ usagePing: true, usagePingLastSent: utcDay(today) }),
    );
    writeUsagePing(dir, true);
    setTime(today);
    expect(await ping.tick()).toBe(false);
  });

  it("sends nothing while the setting is off (the default)", async () => {
    const { fetch, ping } = setup({ enabled: false });
    expect(await ping.tick()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends the version, OS and first report flags, as JSON, with a short timeout", async () => {
    const { fetch, ping } = setup();
    expect(await ping.tick()).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://memento-memory.vercel.app/api/ping");
    expect(url).toBe(PING_URL);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({
      version: "0.1.0-beta.3",
      os: "windows",
      week: true,
      month: true,
      install: "new",
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("says mac on a Mac, and sends nothing on another OS", async () => {
    const mac = setup({ platform: "darwin" });
    await mac.ping.tick();
    const [, init] = mac.fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      version: "0.1.0-beta.3",
      os: "mac",
      week: true,
      month: true,
      install: "new",
    });

    const linux = setup({ platform: "linux" });
    expect(await linux.ping.tick()).toBe(false);
    expect(linux.fetch).not.toHaveBeenCalled();
    expect(pingOs("win32")).toBe("windows");
  });

  it("goes at most once a calendar day, and again when the day changes", async () => {
    const { dir, fetch, ping, setTime } = setup();
    expect(await ping.tick()).toBe(true);
    expect(readUsagePing(dir).lastSent).toBe("2026-12-12");
    setTime(new Date(Date.UTC(2026, 11, 12, 23, 59)));
    expect(await ping.tick()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
    setTime(new Date(Date.UTC(2026, 11, 13, 0, 30)));
    expect(await ping.tick()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(readUsagePing(dir).lastSent).toBe("2026-12-13");
  });

  it("remembers the day across restarts, through config.json", async () => {
    const first = setup();
    await first.ping.tick();
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    const again = createUsagePing({
      dataDir: first.dir,
      version: "0.1.0-beta.3",
      platform: "win32",
      fetch: fetch as unknown as typeof globalThis.fetch,
      now: () => new Date(Date.UTC(2026, 11, 12, 18, 0)),
    });
    expect(await again.tick()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("sends once even when two looks overlap", async () => {
    const { fetch, ping } = setup();
    const both = await Promise.all([ping.tick(), ping.tick()]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("ignores a failure, and tries again on the next look", async () => {
    let fail = true;
    const { fetch, ping } = setup({
      answer: async () => {
        if (fail) throw new TypeError("fetch failed");
        return new Response(null, { status: 204 });
      },
    });
    expect(await ping.tick()).toBe(false);
    fail = false;
    expect(await ping.tick()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("after a timeout, doesn't send again that day (it may have been counted)", async () => {
    const { fetch, ping } = setup({
      answer: async () => {
        throw new DOMException("The operation timed out.", "TimeoutError");
      },
    });
    expect(await ping.tick()).toBe(false);
    expect(await ping.tick()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("still goes only once a day when config.json can't be written", async () => {
    const { dir, fetch, ping } = setup();
    // While the request is out, config.json turns into something Kepler refuses to overwrite.
    fetch.mockImplementationOnce(async () => {
      writeFileSync(join(dir, "config.json"), "[1]");
      return new Response(null, { status: 204 });
    });
    expect(await ping.tick()).toBe(true);
    writeFileSync(join(dir, "config.json"), JSON.stringify({ usagePing: true }));
    expect(await ping.tick()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("is logged under What leaves this PC", async () => {
    const { dir, ping } = setup();
    await ping.tick();
    const log = readFileSync(join(dir, "logs", "network.log"), "utf8");
    expect(log).toContain(`usage count: ${PING_URL} (Memento 0.1.0-beta.3, windows)`);
  });

  it("names the UTC day as YYYY-MM-DD", () => {
    expect(utcDay(new Date(Date.UTC(2026, 0, 5, 23, 59)))).toBe("2026-01-05");
  });
});

describe("starting the usage count", () => {
  it.each([false, true])(
    "never sends when updates are disabled (packaged %s)",
    async (packaged) => {
      vi.useFakeTimers();
      try {
        const dir = fresh();
        writeUsagePing(dir, true);
        const fetch = vi.fn(async () => new Response(null, { status: 204 }));
        const { nudge } = startUsagePing({
          dataDir: dir,
          version: "0.1.0",
          platform: "win32",
          packaged,
          env: { KEPLER_UPDATES: "off" },
          fetch: fetch as unknown as typeof globalThis.fetch,
        });
        nudge();
        await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("in the installed app: a little after start, then when the day changes", async () => {
    vi.useFakeTimers({
      now: new Date(Date.UTC(2026, 11, 12, 23, 0)),
      toFake: ["setTimeout", "setInterval", "Date"],
    });
    try {
      const dir = fresh();
      writeUsagePing(dir, true);
      const fetch = vi.fn(async () => new Response(null, { status: 204 }));
      startUsagePing({
        dataDir: dir,
        version: "0.1.0",
        platform: "win32",
        packaged: true,
        env: {},
        fetch: fetch as unknown as typeof globalThis.fetch,
      });
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetch).toHaveBeenCalledOnce();
      // 23:00 → 23:30: same day, nothing more.
      await vi.advanceTimersByTimeAsync(29 * 60 * 1000);
      expect(fetch).toHaveBeenCalledOnce();
      // The hourly look after midnight sends the new day's count.
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
