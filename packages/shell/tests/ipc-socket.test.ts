import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CliOpenMessage,
  startControlServer,
  trySendToRunningInstance,
} from "../src/ipc-socket.ts";

let tmpDir = "";

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "inkshine-sock-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe("@inkshine/shell Unix-socket single-instance IPC", () => {
  it("hands off CLI open paths to a running instance in milliseconds", async () => {
    const sockPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\inkshine-test-${process.pid}-${Date.now()}`
        : path.join(tmpDir, "inkshine-test.sock");
    const received: CliOpenMessage[] = [];
    const server = await startControlServer(sockPath, (msg) => received.push(msg));

    try {
      const t0 = performance.now();
      const delivered = await trySendToRunningInstance(sockPath, {
        type: "open",
        cwd: "/tmp",
        targets: ["README.md"],
      });
      const elapsedMs = performance.now() - t0;

      expect(delivered).toBe(true);
      expect(elapsedMs).toBeLessThan(100);
      expect(received).toHaveLength(1);
      expect(received[0]?.targets).toEqual(["README.md"]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
