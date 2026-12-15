/* eslint-disable @typescript-eslint/no-require-imports */
const { contextBridge, ipcRenderer } = require("electron");

const MAX_ENVELOPE_BYTES = 64 * 1024 * 1024;

contextBridge.exposeInMainWorld("cipherDesktop", Object.freeze({
  readVault() {
    return ipcRenderer.invoke("cipher-vault:read");
  },
  writeVault(envelopeJson) {
    if (typeof envelopeJson !== "string" || new TextEncoder().encode(envelopeJson).byteLength > MAX_ENVELOPE_BYTES) {
      return Promise.reject(new TypeError("只能写入小于 64 MB 的加密保险库 JSON 文本。"));
    }
    return ipcRenderer.invoke("cipher-vault:write", envelopeJson);
  },
  clearVault() {
    return ipcRenderer.invoke("cipher-vault:clear");
  },
}));
