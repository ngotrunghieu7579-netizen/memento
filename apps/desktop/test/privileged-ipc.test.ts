import { pathToFileURL } from "node:url";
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

// Chromium leaves some characters as they are that pathToFileURL encodes.
it.each(["JANEDO~1", "a [b] {c}", "50% đá"])(
  "trusts its own page in a folder named %s",
  (folder) => {
    const url = pathToFileURL(`/apps/${folder}/index.html`).href;
    const frame = { url: "" };
    const sender = { isDestroyed: () => false, mainFrame: frame } as unknown as WebContents;
    registerPage(sender, url);
    for (const spelled of [
      url,
      url.replace("%7E", "~").replaceAll("%5B", "[").replaceAll("%5D", "]"),
    ]) {
      frame.url = `${spelled}#recovery`;
      expect(trustedPage(sender)).toBe(true);
      for (const other of [
        `${spelled}?other`,
        spelled.replace("/index", "%2Findex"),
        spelled.replace("/index", "/other/index"),
      ]) {
        frame.url = other;
        expect(trustedPage(sender)).toBe(false);
      }
    }
  },
);

it.each([
  ["file:///C:/Users/JANEDO%7E1/index.html", "file:///C:/Users/JANEDO~1/index.html"],
  ["file:///apps/a%5B1%5D/index.html", "file:///apps/a[1]/index.html"],
])("trusts its own page when Node and Chromium spell %s differently", (registered, loaded) => {
  const frame = { url: loaded };
  const sender = { isDestroyed: () => false, mainFrame: frame } as unknown as WebContents;
  registerPage(sender, registered);
  expect(trustedPage(sender)).toBe(true);
  for (const other of [
    loaded.replace("index.html", "other.html"),
    loaded.replace("/index.html", "%2Findex.html"),
    loaded.replace("index.html", "index.html?x"),
    loaded.replace("file:///", "file://server/"),
  ]) {
    frame.url = other;
    expect(trustedPage(sender)).toBe(false);
  }
});
