/* eslint-disable @typescript-eslint/no-require-imports */
const { app, BrowserWindow, dialog, ipcMain, protocol, session, shell } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const APP_SCHEME = "cipher-vault";
const APP_HOST = "app";
const VAULT_FILE_NAME = "ciphervault.cvault";
const MAX_ENVELOPE_BYTES = 64 * 1024 * 1024;
const ENVELOPE_KEYS = ["version", "kdf", "iterations", "salt", "iv", "ciphertext", "revision", "updatedAt"];
let mainWindow;

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      allowServiceWorkers: true,
    },
  },
]);

function isCanonicalBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0) return false;
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return false;
  return Buffer.from(value, "base64").toString("base64") === value;
}

function validateEnvelopeText(serialized) {
  if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > MAX_ENVELOPE_BYTES) {
    throw new TypeError("保险库密文包必须是小于 64 MB 的 JSON 文本。");
  }

  let value;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new TypeError("保险库密文文件不是有效 JSON。");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("保险库密文包必须是对象。");
  }
  const keys = Object.keys(value);
  if (
    keys.length !== ENVELOPE_KEYS.length ||
    ENVELOPE_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(value, key)) ||
    value.version !== 1 ||
    value.kdf !== "PBKDF2-SHA256" ||
    value.iterations !== 600_000 ||
    !isCanonicalBase64(value.salt) || Buffer.from(value.salt, "base64").length !== 16 ||
    !isCanonicalBase64(value.iv) || Buffer.from(value.iv, "base64").length !== 12 ||
    !isCanonicalBase64(value.ciphertext) || Buffer.from(value.ciphertext, "base64").length < 16 ||
    !Number.isSafeInteger(value.revision) || value.revision < 1 ||
    typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))
  ) {
    throw new TypeError("保险库密文包字段或加密参数不符合 CipherVault 格式。");
  }
  return value;
}

function getDataPaths() {
  const installDirectory = app.isPackaged ? path.dirname(app.getPath("exe")) : app.getAppPath();
  const dataDirectory = path.join(installDirectory, "data");
  return { dataDirectory, vaultPath: path.join(dataDirectory, VAULT_FILE_NAME) };
}

async function ensureDataDirectory(dataDirectory) {
  try {
    await fs.mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    const info = await fs.lstat(dataDirectory);
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error("安装目录中的 data 必须是普通目录，不能是符号链接。");
    }
  } catch (error) {
    throw new Error(
      `无法创建或访问安装目录中的 data 文件夹：${dataDirectory}。请将 CipherVault 安装到当前 Windows 用户具有写入权限的目录（例如用户目录下），然后重试。`,
      { cause: error },
    );
  }
}

async function assertRegularVaultFile(vaultPath) {
  try {
    const info = await fs.lstat(vaultPath);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("保险库路径不是普通文件。");
    if (info.size > MAX_ENVELOPE_BYTES) throw new Error("保险库文件超过 64 MB 上限。");
    return true;
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") return false;
    throw error;
  }
}

function assertTrustedSender(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) {
    throw new Error("拒绝来自非主界面的保险库存储请求。");
  }
  const frameUrl = event.senderFrame?.url;
  if (typeof frameUrl !== "string") throw new Error("拒绝来自未知窗口的保险库存储请求。");
  let url;
  try {
    url = new URL(frameUrl);
  } catch {
    throw new Error("拒绝来自未知窗口的保险库存储请求。");
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.hostname !== APP_HOST) {
    throw new Error("拒绝来自非 CipherVault 界面的保险库存储请求。");
  }
}

async function readVault(event) {
  assertTrustedSender(event);
  const { vaultPath } = getDataPaths();
  if (!(await assertRegularVaultFile(vaultPath))) return null;

  try {
    const serialized = await fs.readFile(vaultPath, "utf8");
    const envelope = validateEnvelopeText(serialized);
    return `${JSON.stringify(envelope, null, 2)}\n`;
  } catch (error) {
    throw new Error(`无法读取或验证本机密文保险库：${vaultPath}。文件未被修改。${error instanceof Error ? ` ${error.message}` : ""}`, { cause: error });
  }
}

async function writeVault(event, serialized) {
  assertTrustedSender(event);
  const envelope = validateEnvelopeText(serialized);
  const normalized = `${JSON.stringify(envelope, null, 2)}\n`;
  const { dataDirectory, vaultPath } = getDataPaths();
  await ensureDataDirectory(dataDirectory);
  await assertRegularVaultFile(vaultPath);

  const temporaryPath = path.join(dataDirectory, `.${VAULT_FILE_NAME}.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporaryPath, normalized, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await fs.rename(temporaryPath, vaultPath);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true }).catch(() => {});
    throw new Error(
      `无法写入安装目录中的密文保险库：${vaultPath}。没有保存任何明文。请将 CipherVault 安装到当前 Windows 用户具有写入权限的目录，然后重试。`,
      { cause: error },
    );
  }
}

async function clearVault(event) {
  assertTrustedSender(event);
  const { vaultPath } = getDataPaths();
  if (!(await assertRegularVaultFile(vaultPath))) return;
  try {
    await fs.unlink(vaultPath);
  } catch (error) {
    throw new Error(`无法删除密文保险库文件：${vaultPath}。请检查安装目录权限。`, { cause: error });
  }
}

function contentTypeFor(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return ({
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  })[extension] ?? "application/octet-stream";
}

function registerStaticAppProtocol() {
  const staticRoot = path.resolve(app.getAppPath(), "out");
  const rootPrefix = `${staticRoot}${path.sep}`.toLowerCase();
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== "GET") return new Response("Method Not Allowed", { status: 405 });
    const url = new URL(request.url);
    if (url.hostname !== APP_HOST) return new Response("Not Found", { status: 404 });

    let requestedPath;
    try {
      requestedPath = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad Request", { status: 400 });
    }
    if (requestedPath === "/") requestedPath = "/index.html";
    const filePath = path.resolve(staticRoot, `.${requestedPath}`);
    const comparablePath = filePath.toLowerCase();
    if (comparablePath !== staticRoot.toLowerCase() && !comparablePath.startsWith(rootPrefix)) {
      return new Response("Forbidden", { status: 403 });
    }

    try {
      const content = await fs.readFile(filePath);
      return new Response(content, {
        status: 200,
        headers: {
          "Content-Type": contentTypeFor(filePath),
          "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
          "X-Frame-Options": "DENY",
        },
      });
    } catch (error) {
      if (error && typeof error === "object" && error.code === "ENOENT") return new Response("Not Found", { status: 404 });
      console.error("Static app resource failed to load:", error);
      return new Response("Internal Server Error", { status: 500 });
    }
  });
}

function configureBackupDownload(window) {
  window.webContents.session.on("will-download", async (event, item) => {
    const suggestedName = item.getFilename();
    if (!suggestedName.toLowerCase().endsWith(".cvault")) {
      item.cancel();
      return;
    }
    item.pause();
    let result;
    try {
      result = await dialog.showSaveDialog(window, {
        title: "保存 CipherVault 加密备份",
        defaultPath: path.join(app.getPath("documents"), path.basename(suggestedName)),
        buttonLabel: "保存密文备份",
        filters: [{ name: "CipherVault 加密备份", extensions: ["cvault"] }],
      });
    } catch (error) {
      item.cancel();
      dialog.showErrorBox("无法导出密文备份", error instanceof Error ? error.message : "文件对话框打开失败。");
      return;
    }
    if (result.canceled || !result.filePath) {
      item.cancel();
      return;
    }
    item.setSavePath(result.filePath);
    item.resume();
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 360,
    minHeight: 600,
    show: false,
    backgroundColor: "#070b14",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") void shell.openExternal(parsed.href);
    } catch {
      // Invalid or unsupported URLs are denied.
    }
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    if (targetUrl.startsWith(`${APP_SCHEME}://${APP_HOST}/`)) return;
    event.preventDefault();
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") void shell.openExternal(parsed.href);
    } catch {
      // Invalid or unsupported URLs are denied.
    }
  });
  configureBackupDownload(mainWindow);
  void mainWindow.loadURL(`${APP_SCHEME}://${APP_HOST}/`);
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerStaticAppProtocol();
    ipcMain.handle("cipher-vault:read", readVault);
    ipcMain.handle("cipher-vault:write", writeVault);
    ipcMain.handle("cipher-vault:clear", clearVault);
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    createMainWindow();
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}
