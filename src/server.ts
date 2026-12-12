import { buildApp } from "./app.js";
import { env } from "./config/env.js";
import { sqlite } from "./db/client.js";
import { logger } from "./lib/logger.js";
import { startWorkers } from "./workers/index.js";

const app = await buildApp();

try {
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
} catch (err) {
  logger.error(err, "Server failed to start");
  process.exit(1);
}

const stopWorkers = startWorkers();
let stopping = false;

async function shutdown() {
  if (stopping) return;
  stopping = true;
  const workersStopped = stopWorkers();

  try {
    await app.close();
  } catch (err) {
    logger.error(err, "Server failed to shut down cleanly");
    process.exitCode = 1;
  } finally {
    await workersStopped;
    sqlite.close();
  }
}

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
