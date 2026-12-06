import { createServer } from "node:http";
import { SearchError } from "./xplore.js";

function json(response, status, payload, retryAfter) {
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  if (retryAfter) response.setHeader("Retry-After", String(retryAfter));
  response.writeHead(status).end(JSON.stringify(payload));
}

export function createWorkerServer(worker) {
  return createServer(async (request, response) => {
    const url = new URL(`http://worker.invalid${request.url.startsWith("/") ? request.url : "/"}`);
    if (request.method !== "GET") {
      response.setHeader("Allow", "GET");
      return json(response, 405, { error: "method_not_allowed" });
    }
    if (url.pathname === "/healthz") return json(response, 200, { ok: true });
    if (url.pathname !== "/search") return json(response, 404, { error: "not_found" });

    const query = url.searchParams.get("query")?.trim();
    const pageText = url.searchParams.get("page") ?? "1";
    const page = Number(pageText);
    if (!query || query.length > 2048 || !/^[1-9]\d*$/.test(pageText) || !Number.isSafeInteger(page)) {
      return json(response, 400, { error: "invalid_search" });
    }

    try {
      const results = await worker.search(query, page);
      return json(response, 200, { results });
    } catch (error) {
      if (error instanceof SearchError) {
        console.warn(`${error.code}: ${error.message}`);
        return json(response, error.status, { error: error.code }, error.retryAfter);
      }
      // Playwright errors can include the full URL; keep search terms out of logs.
      console.error(`worker_error: ${error.name}`);
      return json(response, 502, { error: "worker_error" });
    }
  });
}
