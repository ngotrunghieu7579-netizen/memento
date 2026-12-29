// Loaded into the app under test, before its own code (see quiet-windows.ts).
const { app, dialog, Menu } = require("electron");

// A window nobody can see must still draw and run its timers.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

app.on("browser-window-created", (_event, win) => {
  win.setSkipTaskbar(true);
  // Transparent where it is: moved off screen, Windows gives it a slightly different size.
  win.setOpacity(0);
  win.setIgnoreMouseEvents(true);
  win.focus = () => {};
  win.show = () => {
    if (win.getOpacity() !== 0) {
      app.exit(1);
      return;
    }
    win.showInactive();
  };
});

// A Mac's own menus and alerts would open on the screen of whoever is working, and wait there. They
// are kept here instead, for native-ui.ts to read and answer.
if (process.platform === "darwin") {
  // No icon in the Dock, so a run never takes the focus or adds an app to switch to.
  app.setActivationPolicy("accessory");
  // A panel gets the size the app asks for, even when a hosted Mac's screen is smaller. macOS still
  // fits a new window to the screen, so its size is set again before the app places it.
  app.on("web-contents-created", (_event, contents) => {
    const sizes = new Map();
    const setHandler = contents.setWindowOpenHandler.bind(contents);
    contents.setWindowOpenHandler = (handler) =>
      setHandler((details) => {
        const answer = handler(details);
        const options = answer.overrideBrowserWindowOptions;
        if (options) {
          options.enableLargerThanScreen = true;
          sizes.set(details.frameName, options);
        }
        return answer;
      });
    contents.on("did-create-window", (child, { frameName }) => {
      const { width, height } = sizes.get(frameName) ?? {};
      if (width && height) child.setSize(width, height);
    });
  });
  const asked = { menu: null, alert: null };
  globalThis.__asked = asked;
  Menu.prototype.popup = function popup(options = {}) {
    asked.menu = {
      menu: this,
      x: options.x,
      y: options.y,
      close: () => {
        asked.menu = null;
        options.callback?.();
      },
    };
  };
  dialog.showMessageBox = (...args) =>
    new Promise((resolve) => {
      asked.alert = {
        options: args[args.length - 1],
        answer: (response) => {
          asked.alert = null;
          resolve({ response, checkboxChecked: false });
        },
      };
    });
}
