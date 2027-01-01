import { closeDb } from "../server/db";
import { log } from "../server/log";
import { startWorker } from "../server/worker";

const worker = startWorker();
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    log.info({ signal }, "shutting down");
    await worker.stop();
    await closeDb();
    process.exit(0);
  });
