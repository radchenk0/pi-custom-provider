/**
 * Minimal mock OpenAI-compatible server for tests.
 * Serves GET /v1/models → { data: models }; 401 unless
 * Authorization: Bearer test-key.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface ModelInfoEntry {
  model_name: string;
  max_input_tokens?: unknown;
  max_output_tokens?: unknown;
  model_info?: {
    reasoning_effort_levels?: unknown;
    max_input_tokens?: unknown;
    max_output_tokens?: unknown;
  };
}

export interface ChatCall {
  model: string;
  reasoning_effort?: string;
  max_tokens?: number;
}

export interface MockOpenAIOptions {
  /** When set, GET /v1/model/info answers { data: modelInfo } (Bearer-checked). */
  modelInfo?: ModelInfoEntry[];
  /**
   * Handler for POST /v1/chat/completions. Default (no handler): 400 — a
   * chat endpoint that rejects every probe value (a chat model without
   * effort support). Return 404 for non-chat models. Every call is
   * recorded in chatCalls regardless of the handler.
   */
  onChat?: (body: ChatCall, auth: string | undefined) => { status: number } | Promise<{ status: number }>;
}

export interface MockOpenAI {
  url: string;
  stop(): Promise<void>;
  setModels(models: { id: string; name?: string }[]): void;
  requestCount: number;
  chatCalls: ChatCall[];
}

export async function startMockOpenAI(
  models: { id: string; name?: string }[],
  options: MockOpenAIOptions = {},
): Promise<MockOpenAI> {
  let current = models;
  let count = 0;
  const chatCalls: ChatCall[] = [];
  const server: Server = createServer((req, res) => {
    count++;
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      if (req.headers.authorization !== "Bearer test-key") {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid api key" } }));
        return;
      }
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", async () => {
        let body: ChatCall = {};
        try {
          body = JSON.parse(raw) as ChatCall;
        } catch {
          // malformed body: record empty, answer via handler
        }
        chatCalls.push(body);
        const result = options.onChat ? await options.onChat(body, req.headers.authorization) : { status: 400 };
        const status = result.status;
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(status === 200 ? { choices: [] } : { error: { message: "probe" } }));
      });
      return;
    }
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
    chatCalls,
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
