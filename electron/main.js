const { app, BrowserWindow, shell, dialog } = require("electron");
const path = require("path");
const { spawn, execSync } = require("child_process");
const fs = require("fs");
const net = require("net");

// Keep a global reference to prevent GC
let mainWindow = null;
let serverProcess = null;
let serverPort = 3000;

const isDev = !app.isPackaged;

// App paths
function getNextStandalonePath() {
  if (isDev) {
    return path.join(__dirname, "..", "web", ".next", "standalone");
  }
  return path.join(__dirname, "next-standalone");
}

function getResourcesPath() {
  if (isDev) {
    return path.join(__dirname);
  }
  return process.resourcesPath;
}

// Find a free port
function findFreePort(startPort = 3000) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(startPort, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
    server.on("error", () => {
      resolve(findFreePort(startPort + 1));
    });
  });
}

// Wait for the Next.js server to be ready
function waitForServer(port, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    function check() {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error("Server start timeout"));
      }
      const req = require("http").get(
        `http://127.0.0.1:${port}`,
        (res) => {
          resolve();
        }
      );
      req.on("error", () => {
        setTimeout(check, 300);
      });
      req.setTimeout(2000, () => {
        req.destroy();
        setTimeout(check, 300);
      });
    }
    check();
  });
}

// Start the Next.js standalone server
function startNextServer(port) {
  const standalonePath = getNextStandalonePath();
  const serverJs = path.join(standalonePath, "server.js");

  if (!fs.existsSync(serverJs)) {
    console.error("server.js not found at:", serverJs);
    dialog.showErrorBox(
      "Stitch - Server Not Found",
      `Could not find the server at:\n${serverJs}\n\nPlease rebuild the app.`
    );
    app.quit();
    return null;
  }

  // Data directory: store in AppData for Windows
  const dataDir = path.join(app.getPath("userData"), "data");
  fs.mkdirSync(dataDir, { recursive: true });

  const env = {
    ...process.env,
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    MOONDREAM_DATA_DIR: dataDir,
    MOONDREAM_DB_PATH: path.join(dataDir, "stitch.sqlite3"),
  };

  console.log(`[stitch] Starting server on port ${port}`);
  console.log(`[stitch] Data dir: ${dataDir}`);

  // Use the system node if available, otherwise try process.execPath
  // In packaged Electron, process.execPath is the Electron binary, not Node.
  let nodeExe = "node";
  try {
    execSync("node --version", { stdio: "pipe" });
  } catch {
    nodeExe = process.execPath;
  }

  const child = spawn(nodeExe, [serverJs], {
    cwd: standalonePath,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  child.stdout?.on("data", (d) => console.log(`[next] ${d.toString().trim()}`));
  child.stderr?.on("data", (d) => console.error(`[next] ${d.toString().trim()}`));
  child.on("error", (err) => console.error("[next] spawn error:", err));
  child.on("exit", (code) => {
    console.log(`[next] exited with code ${code}`);
    if (code !== 0 && code !== null) {
      // Server crashed — show error
      if (mainWindow && !mainWindow.isDestroyed()) {
        dialog.showErrorBox("Stitch - Server Error", `The server exited with code ${code}.`);
      }
    }
  });

  return child;
}

// Create the splash screen
function createSplashWindow() {
  const splash = new BrowserWindow({
    width: 400,
    height: 300,
    frame: false,
    transparent: true,
    resizable: false,
    alwaysOnTop: true,
    icon: path.join(__dirname, "app-icon.ico"),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  splash.loadFile(path.join(__dirname, "splash.html"));
  return splash;
}

// Create the main application window
function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    title: "Stitch",
    icon: path.join(__dirname, "app-icon.ico"),
    backgroundColor: "#0a0a0a",
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  // Open external links in browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http")) shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  return mainWindow;
}

// Main startup flow
app.whenReady().then(async () => {
  const splash = createSplashWindow();

  try {
    serverPort = await findFreePort(3000);
    serverProcess = startNextServer(serverPort);

    if (!serverProcess) return;

    await waitForServer(serverPort, 45000);

    const win = createMainWindow(serverPort);
    win.once("ready-to-show", () => {
      splash.destroy();
      win.show();
      win.focus();
    });

    // Fallback: if ready-to-show doesn't fire fast enough
    setTimeout(() => {
      if (!splash.isDestroyed()) splash.destroy();
      if (win && !win.isVisible()) {
        win.show();
        win.focus();
      }
    }, 8000);
  } catch (err) {
    splash.destroy();
    dialog.showErrorBox(
      "Stitch - Startup Error",
      `Failed to start the application:\n${err.message}`
    );
    app.quit();
  }
});

app.on("window-all-closed", () => {
  // On Windows, quit when all windows are closed
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
  app.quit();
});

app.on("before-quit", () => {
  if (serverProcess) {
    serverProcess.kill();
    serverProcess = null;
  }
});

app.on("activate", () => {
  if (mainWindow === null) {
    createMainWindow(serverPort);
  }
});
