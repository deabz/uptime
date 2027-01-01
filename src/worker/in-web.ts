import { startWorker } from "../server/worker";

const worker = startWorker();
process.once("SIGTERM", () => void worker.stop());
process.once("SIGINT", () => void worker.stop());
