// Only the app's registered top-level document gets a host connection or
// privileged IPC. A BrowserWindow alone is insufficient, including on macOS
// where panels are about:blank children without their own preload.
import { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain, type WebContents } from "electron";

const pages = new WeakMap<WebContents, string>();
function documentUrl(raw: string) {
  const url = new URL(raw);
  url.hash = "";
  // pathToFileURL writes ~ and [ as %7E and %5B, and Chromium does not. Spell each name one way.
  if (url.protocol === "file:")
    url.pathname = url.pathname
      .split("/")
      .map((name) => encodeURIComponent(decodeURIComponent(name)))
      .join("/");
  return url.href;
}
export function registerPage(sender: WebContents, url: string) {
  pages.set(sender, documentUrl(url));
}
export function trustedPage(sender: WebContents) {
  try {
    const expected = pages.get(sender);
    return !!expected && !sender.isDestroyed() && documentUrl(sender.mainFrame.url) === expected;
  } catch {
    return false;
  } // A frame can disappear between dispatch and delivery.
}
function trusted(event: IpcMainEvent | IpcMainInvokeEvent) {
  return trustedPage(event.sender) && event.senderFrame === event.sender.mainFrame;
}
export const trustedIpc = {
  handle(channel: string, listener: Parameters<typeof ipcMain.handle>[1]) {
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error("Untrusted IPC sender");
      return listener(event, ...args);
    });
  },
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void) {
    ipcMain.on(channel, (event, ...args) => {
      if (trusted(event)) listener(event, ...args);
    });
  },
};
