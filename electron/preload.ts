import { contextBridge, ipcRenderer } from 'electron';

export interface QuantuneDesktopRuntimeInfo {
  appVersion: string;
  electronVersion: string;
  nodeVersion: string;
  platform: NodeJS.Platform;
  arch: string;
  lowRamProfile: '8gb' | 'standard';
  safeGraphics: boolean;
  serverUrl: string;
  projectsDir: string;
  bundledFfmpeg: boolean;
}

export interface QuantuneDesktopProjectMeta {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface QuantuneDesktopBridge {
  readonly isDesktop: true;
  readonly platform: NodeJS.Platform;
  getRuntimeInfo: () => Promise<QuantuneDesktopRuntimeInfo>;
  openProjectsFolder: () => Promise<{ ok: boolean; path: string; error?: string }>;
  saveProjectFile: (payload: {
    fileName: string;
    jsonContent: string;
  }) => Promise<{ ok: boolean; fileName?: string; fullPath?: string; byteLength?: number; error?: string }>;
  listProjectFiles: () => Promise<{
    ok: boolean;
    projectsDir: string;
    files: QuantuneDesktopProjectMeta[];
    error?: string;
  }>;
  loadProjectFile: (
    fileName: string
  ) => Promise<{ ok: boolean; fileName?: string; jsonContent?: string; error?: string }>;
}

const bridge: QuantuneDesktopBridge = {
  isDesktop: true,
  platform: process.platform,
  getRuntimeInfo: () => ipcRenderer.invoke('quantune:get-runtime-info'),
  openProjectsFolder: () => ipcRenderer.invoke('quantune:open-projects-folder'),
  saveProjectFile: (payload) => ipcRenderer.invoke('quantune:save-project-file', payload),
  listProjectFiles: () => ipcRenderer.invoke('quantune:list-project-files'),
  loadProjectFile: (fileName) => ipcRenderer.invoke('quantune:load-project-file', fileName),
};

contextBridge.exposeInMainWorld('quantuneDesktop', bridge);
