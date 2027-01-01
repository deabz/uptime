/** Single-service mode: RUN_WORKER_IN_WEB=true runs the worker inside the web server. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.RUN_WORKER_IN_WEB === "true") await import("./worker/in-web");
}
