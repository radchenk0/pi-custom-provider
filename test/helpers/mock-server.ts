/**
 * Minimal mock OpenAI-compatible server for tests.
 * Serves GET /v1/models → { data: models }; 401 unless
 * Authorization: Bearer test-key.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface ModelInfoEntry {
  model_name: string;
  model_info?: { reasoning_effort_levels?: unknown };
}

export interface MockOpenAIOptions {
  /** When set, GET /v1/model/info answers { data: modelInfo } (Bearer-checked). */
  modelInfo?: ModelInfoEntry[];
}

export interface MockOpenAI {
  url: string;
  stop(): Promise<void>;
  setModels(models: { id: string; name?: string }[]): void;
  requestCount: number;
}

export async function startMockOpenAI(
  models: { id: string; name?: string }[],
  options: MockOpenAIOptions = {},
): Promise<MockOpenAI> {
  let current = models;
  let count = 0;
  const server: Server = createServer((req, res) => {
    count++;
    if (req.url === "/v1/models") {
      if (req.headers.authorization !== "Bearer test-key") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid api key" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: current }));
      return;
    }
    if (req.url === "/v1/model/info") {
      if (options.modelInfo === undefined) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "not found" } }));
        return;
      }
      if (req.headers.authorization !== "Bearer test-key") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid api key" } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: options.modelInfo }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "not found" } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    async stop() {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    },
    setModels(m) {
      current = m;
    },
    get requestCount() {
      return count;
    },
  };
}
