import { createWorkerServer } from "./server.js";
import { XploreWorker } from "./xplore.js";

function positiveInteger(name, fallback, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

const host = process.env.HOST ?? "127.0.0.1";
const port = positiveInteger("PORT", 8081, 65535);
const worker = new XploreWorker({
  proxy: process.env.IEEE_XPLORE_PROXY,
  executablePath: process.env.IEEE_CHROMIUM_PATH,
  headless: process.env.IEEE_XPLORE_HEADLESS !== "false",
  concurrency: positiveInteger("IEEE_XPLORE_CONCURRENCY", 2, 8),
  timeout: positiveInteger("IEEE_XPLORE_TIMEOUT_MS", 6500, 120000),
});

await worker.start();
const server = createWorkerServer(worker);
server.listen(port, host, () => console.log(`IEEE Xplore worker listening on ${host}:${port}`));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(async () => { await worker.close(); }));
}
