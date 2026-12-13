import { type ExternalFileEvent, err } from "@inkshine/contracts";

export interface HttpHostClientOptions {
  readonly url: string;
  readonly token: string;
  readonly onExternalEvent: (event: ExternalFileEvent) => void;
  readonly onConnectionLost: (reason: string) => void;
  readonly onClose?: () => void;
}

export function normalizeRemoteHttpUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if ((proto === "http:" || proto === "https:") && parsed.host) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

export class HttpHostClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly onExternalEvent: (event: ExternalFileEvent) => void;
  private readonly onConnectionLost: (reason: string) => void;
  private readonly onClose?: () => void;

  private cachedWorkspaceRoot: string | null = null;
  private closed = false;
  private closeInvoked = false;
  private streamAbort: AbortController | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: HttpHostClientOptions) {
    this.baseUrl = options.url.trim().replace(/\/+$/, "");
    this.token = options.token;
    this.onExternalEvent = options.onExternalEvent;
    this.onConnectionLost = options.onConnectionLost;
    this.onClose = options.onClose;
  }

  getWorkspaceRoot(): string | null {
    return this.cachedWorkspaceRoot;
  }

  setWorkspaceRootCache(root: string | null): void {
    this.cachedWorkspaceRoot = root;
  }

  async checkHealth(): Promise<boolean> {
    if (this.closed) return false;
    try {
      const res = await fetch(`${this.baseUrl}/api/health`, {
        method: "GET",
        signal: AbortSignal.timeout(2500),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async invokeRpc<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    try {
      const res = await fetch(`${this.baseUrl}/api/rpc`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({ method, params }),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text();
      if (!res.ok) {
        return this.fallbackForRpcFailure(method, `HTTP ${res.status}: ${text}`) as T;
      }
      const parsed = JSON.parse(text) as { result?: T };
      const result = parsed.result as unknown;
      if (
        method === "workspaces.open" &&
        result &&
        typeof result === "object" &&
        (result as { ok?: boolean }).ok &&
        (result as { value?: { workspaceRoot?: string | null } }).value
      ) {
        const ws = (result as { value: { workspaceRoot?: string | null } }).value.workspaceRoot;
        if (typeof ws === "string" && ws.length > 0) {
          this.cachedWorkspaceRoot = ws;
        }
      } else if (method === "workspace.getRoot") {
        this.cachedWorkspaceRoot = typeof result === "string" && result.length > 0 ? result : null;
      } else if (method === "context.getInitial" && result && typeof result === "object") {
        const ws = (result as { workspaceRoot?: unknown }).workspaceRoot;
        this.cachedWorkspaceRoot = typeof ws === "string" && ws.length > 0 ? ws : null;
      }
      return result as T;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return this.fallbackForRpcFailure(method, message) as T;
    }
  }

  async fetchAsset(docPath: string, relativeAssetPath: string): Promise<Response> {
    try {
      const url = new URL(`${this.baseUrl}/api/asset`);
      url.searchParams.set("doc", docPath);
      url.searchParams.set("asset", relativeAssetPath);
      const upstream = await fetch(url, {
        method: "GET",
        headers: { authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (!upstream.ok) {
        return new Response("Not found", { status: upstream.status });
      }
      const body = await upstream.arrayBuffer();
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": upstream.headers.get("content-type") ?? "application/octet-stream",
          "cache-control": "no-store",
        },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  }

  startEventStream(): void {
    if (this.closed) return;
    this.stopEventStreamLoop();
    void this.runEventLoop(1000);
  }

  reconnectEventsNow(): void {
    if (this.closed) return;
    this.startEventStream();
  }

  close(): void {
    this.closed = true;
    this.stopEventStreamLoop();
    if (!this.closeInvoked) {
      this.closeInvoked = true;
      try {
        this.onClose?.();
      } catch {
        // Ignore teardown errors on close.
      }
    }
  }

  private stopEventStreamLoop(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.streamAbort?.abort();
    this.streamAbort = null;
  }

  private async runEventLoop(backoffMs: number): Promise<void> {
    if (this.closed) return;
    const ac = new AbortController();
    this.streamAbort = ac;

    try {
      const res = await fetch(`${this.baseUrl}/api/events`, {
        method: "GET",
        headers: {
          authorization: `Bearer ${this.token}`,
          accept: "text/event-stream",
        },
        signal: ac.signal,
      });

      if (!res.ok) {
        if (res.status === 401 || res.status === 403) {
          if (!this.closed) this.onConnectionLost(`Host rejected authentication (${res.status})`);
          return;
        }
        this.scheduleReconnect(backoffMs);
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        this.scheduleReconnect(backoffMs);
        return;
      }

      const decoder = new TextDecoder();
      let buffer = "";
      let eventName = "";
      let dataLines: string[] = [];

      while (!this.closed && !ac.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        while (true) {
          const nl = buffer.indexOf("\n");
          if (nl < 0) break;
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);

          if (line.length === 0) {
            if (eventName === "external-file" && dataLines.length > 0) {
              try {
                const payload = JSON.parse(dataLines.join("\n")) as ExternalFileEvent;
                this.onExternalEvent(payload);
              } catch {
                // Ignore malformed SSE payload
              }
            }
            eventName = "";
            dataLines = [];
          } else if (line.startsWith(":")) {
            // Keepalive comment
          } else if (line.startsWith("event:")) {
            eventName = line.slice("event:".length).trim();
          } else if (line.startsWith("data:")) {
            dataLines.push(line.slice("data:".length).trimStart());
          }
        }
      }
    } catch {
      // Retry unless closed
    }

    if (!this.closed && !ac.signal.aborted) {
      this.scheduleReconnect(1000);
    }
  }

  private scheduleReconnect(delayMs: number): void {
    if (this.closed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.runEventLoop(Math.min(delayMs * 2, 10_000));
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private fallbackForRpcFailure(method: string, message: string): unknown {
    if (method === "git.isRepo") return false;
    if (method === "workspace.getRoot") return null;
    return err({ _tag: "IoError", path: method, cause: message });
  }
}
