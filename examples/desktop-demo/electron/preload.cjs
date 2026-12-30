const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("storeClientDemo", {
  getDefaults: () => ipcRenderer.invoke("storeClient:getDefaults"),
  getServerConfig: () => ipcRenderer.invoke("storeClient:getServerConfig"),
  applyServerConfig: (payload) => ipcRenderer.invoke("storeClient:applyServerConfig", payload),
  getMeta: () => ipcRenderer.invoke("storeClient:getMeta"),
  getState: () => ipcRenderer.invoke("storeClient:getState"),
  login: () => ipcRenderer.invoke("storeClient:login"),
  refreshToken: () => ipcRenderer.invoke("storeClient:refreshToken"),
  whoami: () => ipcRenderer.invoke("storeClient:whoami"),
  logout: () => ipcRenderer.invoke("storeClient:logout"),
  openProfile: (payload) => ipcRenderer.invoke("storeClient:openProfile", payload),
  listApps: () => ipcRenderer.invoke("storeClient:listApps"),
  listAgentOsVersions: (platform) => ipcRenderer.invoke("storeClient:listAgentOsVersions", platform),
  listCategories: () => ipcRenderer.invoke("storeClient:listCategories"),
  ensureApp: (input) => ipcRenderer.invoke("storeClient:ensureApp", input),
  loadPublishDraft: (payload) => ipcRenderer.invoke("storeClient:loadPublishDraft", payload),
  getLocalImagePreview: (filePath) => ipcRenderer.invoke("storeClient:getLocalImagePreview", filePath),
  configureWebOAuth: (payload) => ipcRenderer.invoke("storeClient:configureWebOAuth", payload),
  updateWebOAuthCallback: (payload) => ipcRenderer.invoke("storeClient:updateWebOAuthCallback", payload),
  rotateWebOAuthSecret: (appId) => ipcRenderer.invoke("storeClient:rotateWebOAuthSecret", appId),
  pickFile: (opts) => ipcRenderer.invoke("storeClient:pickFile", opts),
  pickDirectory: (opts) => ipcRenderer.invoke("storeClient:pickDirectory", opts),
  packageOnly: (input) => ipcRenderer.invoke("storeClient:packageOnly", input),
  preflight: (input) => ipcRenderer.invoke("storeClient:preflight", input),
  submit: (input) => ipcRenderer.invoke("storeClient:submit", input),
  pollReview: (payload) => ipcRenderer.invoke("storeClient:pollReview", payload),
  stopPollReview: () => ipcRenderer.invoke("storeClient:stopPollReview"),
  cancelReview: (payload) => ipcRenderer.invoke("storeClient:cancelReview", payload),
  onProgress: (listener) => {
    const handler = (_event, message) => listener(message);
    ipcRenderer.on("storeClient:progress", handler);
    return () => ipcRenderer.removeListener("storeClient:progress", handler);
  },
  onReviewSettled: (listener) => {
    const handler = (_event, result) => listener(result);
    ipcRenderer.on("storeClient:reviewSettled", handler);
    return () => ipcRenderer.removeListener("storeClient:reviewSettled", handler);
  },
});