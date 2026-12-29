"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// electron/preload.ts
var preload_exports = {};
module.exports = __toCommonJS(preload_exports);
var import_electron = require("electron");
var bridge = {
  isDesktop: true,
  platform: process.platform,
  getRuntimeInfo: () => import_electron.ipcRenderer.invoke("quantune:get-runtime-info"),
  openProjectsFolder: () => import_electron.ipcRenderer.invoke("quantune:open-projects-folder"),
  saveProjectFile: (payload) => import_electron.ipcRenderer.invoke("quantune:save-project-file", payload),
  listProjectFiles: () => import_electron.ipcRenderer.invoke("quantune:list-project-files"),
  loadProjectFile: (fileName) => import_electron.ipcRenderer.invoke("quantune:load-project-file", fileName)
};
import_electron.contextBridge.exposeInMainWorld("quantuneDesktop", bridge);
