import { createServer, type Server } from "node:http";
import type { Logger, OrchestratorSnapshot } from "./types.ts";
import { noopLogger } from "./logger.ts";

export interface SnapshotProvider {
  getSnapshot(): OrchestratorSnapshot;
}

export class StatusServer {
  private server: Server | null = null;
  private readonly provider: SnapshotProvider;
  private readonly logger: Logger;

  constructor(
    provider: SnapshotProvider,
    logger: Logger = noopLogger,
  ) {
    this.provider = provider;
    this.logger = logger;
  }

  async listen(port: number): Promise<number> {
    if (this.server) throw new Error("Status server is already listening");
    this.server = createServer((request, response) => {
      if (request.method !== "GET") {
        response.writeHead(405, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "method_not_allowed" }));
        return;
      }
      if (request.url === "/healthz") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true }));
        return;
      }
      if (request.url === "/snapshot") {
        try {
          const snapshot = this.provider.getSnapshot();
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(snapshot));
        } catch (error) {
          response.writeHead(503, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "unavailable" }));
          this.logger.warn("status_snapshot_unavailable", { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      response.writeHead(404, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "not_found" }));
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const server = this.server!;
      const onError = (error: Error) => {
        server.off("listening", onListening);
        rejectPromise(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolvePromise();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });
    const address = this.server.address();
    const boundPort = typeof address === "object" && address ? address.port : port;
    this.logger.info("status_server_started", { port: boundPort });
    return boundPort;
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  }
}
