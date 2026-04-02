const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("stitch", {
  platform: process.platform,
  isDesktop: true,
});
