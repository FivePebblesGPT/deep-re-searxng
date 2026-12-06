import assert from "node:assert/strict";
import { test } from "node:test";
import { startFixture, listen } from "./fixture.js";
import { createWorkerServer } from "../src/server.js";
import { XploreWorker } from "../src/xplore.js";

test("private worker separates ordered IEEE results, empty searches and failures", async (t) => {
  const fixture = await startFixture();
  const worker = new XploreWorker({
    origin: fixture.origin,
    executablePath: process.env.IEEE_CHROMIUM_PATH,
    timeout: 1750,
    concurrency: 1,
  });
  const server = createWorkerServer(worker);
  t.after(async () => {
    server.close();
    fixture.server.close();
    await worker.close();
  });
  await worker.start();
  const endpoint = await listen(server);
  const search = (query, page = "1") => fetch(`${endpoint}/search?${new URLSearchParams({ query, page })}`);

  const query = '"physics-based" AND ("level generation" OR "terrain")';
  const first = await search(query);
  assert.equal(first.status, 200);
  const { results } = await first.json();
  assert.deepEqual(results.map((row) => row.url), [
    "https://ieeexplore.ieee.org/document/203",
    "https://ieeexplore.ieee.org/document/190",
  ]);
  assert.deepEqual(results[0], {
    url: "https://ieeexplore.ieee.org/document/203",
    title: "An IEEE paper",
    authors: ["Ada Example", "Grace Example"],
    venue: "IEEE Example Journal",
    year: 2024,
    doi: "10.1109/EXAMPLE.123",
    snippet: "A & B.",
  });
  assert.equal(results[1].year, null);
  assert.equal(results[1].snippet, "");
  assert.deepEqual(fixture.requests.at(-1), { query, page: null, newSearch: "true" });

  const second = await search(query, "2");
  assert.equal(second.status, 200);
  assert.equal((await second.json()).results[0].title, "Page two");
  assert.deepEqual(fixture.requests.at(-1), { query, page: "2", newSearch: "true" });
  assert.deepEqual(await (await search("empty")).json(), { results: [] });
  assert.equal((await search("invalid", "0")).status, 400);

  const inFlight = search("loading");
  const concurrent = await search("loading");
  const outcomes = await Promise.all([inFlight, concurrent]);
  assert.deepEqual(outcomes.map((item) => item.status).sort(), [503, 504]);
  for (const outcome of outcomes) {
    assert.deepEqual(await outcome.json(), { error: outcome.status === 503 ? "worker_busy" : "timeout" });
  }
  for (const [term, status, code] of [
    ["changed", 502, "unexpected_layout"],
    ["blocked", 403, "access_denied"],
    ["challenge", 403, "access_denied"],
  ]) {
    const result = await search(term);
    assert.equal(result.status, status);
    assert.deepEqual(await result.json(), { error: code });
  }

  const limited = await search("rate limit");
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) >= 74);
  const requestCount = fixture.requests.length;
  const cooledDown = await search("would otherwise return results");
  assert.equal(cooledDown.status, 429);
  assert.deepEqual(await cooledDown.json(), { error: "rate_limited" });
  assert.equal(fixture.requests.length, requestCount);
});
