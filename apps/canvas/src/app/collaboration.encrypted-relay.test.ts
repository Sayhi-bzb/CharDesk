import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import WebSocket, { WebSocketServer } from "ws";
import { EncryptedRelayProvider } from "@chardesk/collaboration-protocol/encrypted-relay-provider";
import { buildCollaborationUrl, createCollaborationDescriptor } from "@chardesk/collaboration-protocol/room-link";
import { FreeformEditorSession } from "@chardesk/editor-core/runtime";
import { joinTerminalCollaboration } from "@chardesk/terminal/collaboration";
import { CollaborationRuntime, type CollaborationDescriptorV7 } from "@/domains/collaboration/public";
import { createApplicationEditorHost } from "./compositionRoot";
import { projectArtifactCellStyle } from "@/shared/canvas-appearance/artifact-style";

const closeServer = (server: Server) =>
  new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });

const startOpaqueRelay = async () => {
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  sockets.on("connection", (socket) => {
    socket.on("message", (message, isBinary) => {
      for (const peer of sockets.clients) {
        if (peer !== socket && peer.readyState === WebSocket.OPEN) peer.send(message, { binary: isBinary });
      }
    });
  });
  server.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket, head, (client) => sockets.emit("connection", client));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing relay port");
  return { endpoint: `ws://127.0.0.1:${address.port}`, server, sockets };
};

const createRuntime = () => new CollaborationRuntime({
  createPersistence: async () => ({
    whenSynced: Promise.resolve(),
    destroy: () => {},
    clearData: async () => {},
  }),
  createAwareness: (doc) => new Awareness(doc),
  createProvider: (descriptor, doc, awareness) => {
    if (descriptor.version !== 7) throw new Error("Expected V7 collaboration");
    return new EncryptedRelayProvider(
      descriptor.endpoint ?? "",
      descriptor.roomId,
      descriptor.key,
      doc,
      {
        awareness: awareness as Awareness,
        WebSocketPolyfill: WebSocket as unknown as new (url: string | URL) => globalThis.WebSocket,
        reconnect: false,
      }
    );
  },
});

describe("encrypted collaboration relay", () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
    } satisfies Storage);
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    vi.unstubAllGlobals();
  });

  it("converges Yjs documents while the relay sees only ciphertext", async () => {
    const relay = await startOpaqueRelay();
    cleanups.push(async () => {
      for (const socket of relay.sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => relay.sockets.close(() => resolve()));
      await closeServer(relay.server);
    });
    const observedFrames: Uint8Array[] = [];
    relay.sockets.on("connection", (socket) => {
      socket.on("message", (message) => observedFrames.push(new Uint8Array(message as Buffer)));
    });

    const descriptor: CollaborationDescriptorV7 = {
      version: 7,
      documentVersion: 6,
      mode: "freeform",
      provider: "encrypted-relay",
      roomId: "encrypted-room-123456",
      key: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
      endpoint: relay.endpoint,
    };
    const hostDoc = new Y.Doc();
    const guestDoc = new Y.Doc();
    const host = createRuntime();
    const guest = createRuntime();
    cleanups.push(async () => {
      await Promise.all([host.disconnect(), guest.disconnect()]);
      hostDoc.destroy();
      guestDoc.destroy();
    });

    hostDoc.getMap("content").set("title", "GPU secret");
    guestDoc.getMap("content").set("offline-note", "local draft");
    await host.connect(descriptor, hostDoc, "host");
    await guest.connect(descriptor, guestDoc, "guest");

    await vi.waitFor(() => {
      expect(guestDoc.getMap("content").get("title")).toBe("GPU secret");
      expect(hostDoc.getMap("content").get("offline-note")).toBe("local draft");
      expect(guest.getSnapshot()).toMatchObject({
        documentStatus: "ready",
        connectionStatus: "online",
        canEdit: true,
      });
    }, { timeout: 5_000 });
    guestDoc.getMap("content").set("status", "reviewed");
    await vi.waitFor(() => {
      expect(hostDoc.getMap("content").get("status")).toBe("reviewed");
    });

    const wireText = observedFrames
      .map((frame) => new TextDecoder().decode(frame))
      .join("");
    expect(wireText).not.toContain("GPU secret");
    expect(wireText).not.toContain("reviewed");
  }, 10_000);

  it("shares pasted grid rows and reconnects a Terminal guest", async () => {
    const relay = await startOpaqueRelay();
    cleanups.push(async () => {
      for (const socket of relay.sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => relay.sockets.close(() => resolve()));
      await closeServer(relay.server);
    });
    const host = createApplicationEditorHost();
    const runtime = createRuntime();
    const terminal = new FreeformEditorSession();
    cleanups.push(async () => {
      await runtime.disconnect();
      terminal.dispose();
      await host.dispose();
    });

    const descriptor = createCollaborationDescriptor("freeform", relay.endpoint);
    const { canvas } = host;
    await canvas.ready;
    canvas.commands.grid.replace([]);
    const id = canvas.getState().activeCanvasId;
    canvas.commands.sessions.setCollaboration(id, descriptor);
    const doc = canvas.queries.getCollaborationDocument(id)!;
    await runtime.connect(descriptor, doc);
    await vi.waitFor(() => expect(runtime.getSnapshot().connectionStatus).toBe("online"));
    const hostSockets = new Set(relay.sockets.clients);
    const leave = await joinTerminalCollaboration(
      terminal,
      buildCollaborationUrl(descriptor, "https://chardesk.com/"),
      AbortSignal.timeout(4_000),
      WebSocket as unknown as typeof globalThis.WebSocket
    );
    cleanups.push(leave);
    const readWeb = () => canvas.getState().contentSurface.reader;
    const fixed = { char: "B", color: "#000000", foregroundMode: "fixed" as const };
    const themed = { char: "A", color: "#000000", foregroundMode: "theme" as const };
    canvas.commands.grid.replace([["0,2", themed], ["1,2", fixed]]);
    await vi.waitFor(() => {
      expect(terminal.plane.get({ x: 0, y: 2 })).toEqual(themed);
      expect(terminal.plane.get({ x: 1, y: 2 })).toEqual(fixed);
    });
    const mocha = { color: "#cdd6f4", background: "#1e1e2e" };
    const latte = { color: "#4c4f69", background: "#eff1f5" };
    expect(projectArtifactCellStyle(terminal.plane.get({ x: 0, y: 2 })!, mocha).color).toBe(mocha.color);
    expect(projectArtifactCellStyle(readWeb().get({ x: 0, y: 2 })!, latte).color).toBe(latte.color);
    expect(projectArtifactCellStyle(readWeb().get({ x: 1, y: 2 })!, latte).color).toBe("#000000");
    canvas.commands.staticGrid.setActiveCell({ x: 0, y: 0 });
    expect(await canvas.commands.selection.paste({
      rendererMode: "markdown",
      eventDataTransfer: { getData: (type: string) => type === "text/plain" ? "**界🦀**" : "" } as DataTransfer,
    })).toMatchObject({ status: "applied" });
    await vi.waitFor(() => {
      expect(terminal.plane.materialize()).toEqual(readWeb().materialize());
      expect(terminal.plane.get({ x: 2, y: 0 })).toMatchObject({ char: "🦀", attrs: { bold: true } });
    });

    const guestSocket = [...relay.sockets.clients].find((socket) => !hostSockets.has(socket))!;
    guestSocket.terminate();
    terminal.commands.pointAt({ x: 0, y: 4 });
    const result = terminal.commands.pasteProvided("本地");
    expect(result.status).toBe("pending");
    if (result.status !== "pending") throw new Error("Expected asynchronous paste");
    await expect(result.completion).resolves.toMatchObject({ succeeded: true });
    await vi.waitFor(() => {
      expect(readWeb().get({ x: 0, y: 4 })?.char).toBe("本");
      expect(terminal.plane.materialize()).toEqual(readWeb().materialize());
    }, { timeout: 4_000 });
    canvas.commands.history.undo();
    await vi.waitFor(() => {
      expect(readWeb().get({ x: 0, y: 0 })).toBeUndefined();
      expect(readWeb().get({ x: 0, y: 4 })?.char).toBe("本");
      expect(terminal.plane.materialize()).toEqual(readWeb().materialize());
    });
  }, 10_000);
});
