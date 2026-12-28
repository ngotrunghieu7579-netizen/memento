import type { IpcMainInvokeEvent, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { registerPage, trustedIpc, trustedPage } from "../src/main/ipc";

const main = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn() }));
vi.mock("electron", () => ({ ipcMain: main }));

it.each(["file:///application/renderer/index.html", "http://localhost:5173/"])(
  "only the registered main frame of %s gets privileged IPC",
  (url) => {
    const frame = { url };
    let destroyed = false;
    const sender = { isDestroyed: () => destroyed, mainFrame: frame } as unknown as WebContents;
    const event = { sender, senderFrame: frame } as unknown as IpcMainInvokeEvent;
    const allowed = vi.fn(() => "ok");
    trustedIpc.handle("kepler:test", allowed);
    trustedIpc.on("kepler:event", allowed);
    const invoke = main.handle.mock.calls.at(-1)?.[1];
    const notify = main.on.mock.calls.at(-1)?.[1];
    expect(() => invoke(event)).toThrow(/sender/);
    registerPage(sender, url);
    expect(invoke(event)).toBe("ok");
    notify(event);
    expect(allowed).toHaveBeenCalledTimes(2);
    for (const other of [
      { ...event, senderFrame: null },
      { ...event, senderFrame: { url } },
      { ...event, sender: { ...sender } },
    ]) {
      expect(() => invoke(other)).toThrow(/sender/);
      notify(other);
    }
    for (const changed of [
      "about:blank",
      `${url}subpath`,
      `${url}?other`,
      "file:///unrelated/index.html",
      "https://example.invalid/",
    ]) {
      frame.url = changed;
      expect(trustedPage(sender)).toBe(false);
      expect(() => invoke(event)).toThrow(/sender/);
      notify(event);
    }
    expect(allowed).toHaveBeenCalledTimes(2);
    frame.url = `${url}#recovery`;
    expect(invoke(event)).toBe("ok");
    destroyed = true;
    expect(() => invoke(event)).toThrow(/sender/);
  },
);
