import { closeDb } from "../server/db";
import { startWorker } from "../server/worker";

const worker = startWorker();
let stopping = false;
for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    await worker.stop(); // lets checks and alerts already in progress finish
    if (!process.env.NEXT_MANUAL_SIG_HANDLE) return; // Next closes the server and exits
    await closeDb();
    process.exit(0);
  });
