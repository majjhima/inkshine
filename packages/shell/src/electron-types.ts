// Type declarations for Electron main/preload without requiring the 100 MB npm electron binary on Arch Linux
export interface ElectronApp {
  readonly isPackaged?: boolean;
  getVersion?(): string;
  setName(name: string): void;
  commandLine: { appendSwitch(key: string, value?: string): void };
  requestSingleInstanceLock?(): boolean;
  whenReady(): Promise<void>;
  quit(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface ElectronWebContents {
  id: number;
  send(channel: string, ...args: unknown[]): void;
  on?(event: string, listener: (...args: unknown[]) => void): void;
  setWindowOpenHandler?(handler: (details: { url: string }) => { action: "allow" | "deny" }): void;
}

export interface ElectronBrowserWindow {
  readonly id: number;
  readonly webContents: ElectronWebContents;
  loadFile(filePath: string): Promise<void>;
  loadURL(url: string): Promise<void>;
  focus(): void;
  show(): void;
  setTitle(title: string): void;
  minimize(): void;
  isMaximized(): boolean;
  maximize(): void;
  unmaximize(): void;
  close(): void;
  isDestroyed(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): void;
}

export interface ElectronModule {
  app: ElectronApp;
  BrowserWindow: new (options: Record<string, unknown>) => ElectronBrowserWindow;
  ipcMain: {
    handle(
      channel: string,
      listener: (event: { sender: ElectronWebContents }, ...args: unknown[]) => unknown,
    ): void;
    on(
      channel: string,
      listener: (
        event: { sender: ElectronWebContents; returnValue?: unknown },
        ...args: unknown[]
      ) => void,
    ): void;
  };
  ipcRenderer: {
    invoke(channel: string, ...args: unknown[]): Promise<unknown>;
    sendSync(channel: string, ...args: unknown[]): unknown;
    send(channel: string, ...args: unknown[]): void;
    on(channel: string, listener: (_event: unknown, ...args: unknown[]) => void): void;
    removeListener(channel: string, listener: (_event: unknown, ...args: unknown[]) => void): void;
  };
  contextBridge: {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  };
  dialog: {
    showOpenDialog(
      win: ElectronBrowserWindow | undefined,
      options: Record<string, unknown>,
    ): Promise<{ canceled: boolean; filePaths: string[] }>;
  };
  protocol: {
    registerSchemesAsPrivileged(
      schemes: Array<{ scheme: string; privileges: Record<string, boolean> }>,
    ): void;
    handle(scheme: string, handler: (request: Request) => Promise<Response> | Response): void;
  };
  Menu?: {
    setApplicationMenu(menu: unknown): void;
    buildFromTemplate?(template: readonly Record<string, unknown>[]): unknown;
  };
  shell?: {
    openExternal(url: string): Promise<void>;
  };
  nativeTheme?: {
    readonly shouldUseDarkColors: boolean;
    on?(event: "updated", listener: () => void): void;
  };
}
