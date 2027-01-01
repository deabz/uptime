"use client";
import useSWR, { mutate } from "swr";
import { toast } from "sonner";

export class ApiError extends Error { constructor(message: string, public status: number, public field?: string) { super(message); } }

export async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(`/api/v1${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new ApiError("Can't reach the server. Check your connection.", 0); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith("/auth")) location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data.field);
  return data as T;
}

/** `refresh` only updates what's on screen. The monitoring itself happens on the server. */
export const useApi = <T,>(path: string | null, refresh = 0) => useSWR<T, ApiError>(path, (p: string) => call<T>("GET", p), { refreshInterval: refresh, keepPreviousData: true });
export const reload = (prefix: string) => mutate((k) => typeof k === "string" && k.startsWith(prefix));

/** Runs an action, then reports what actually happened. */
export async function act(fn: () => Promise<unknown>, done: string, ...prefixes: string[]) {
  try { await fn(); toast.success(done); await Promise.all(prefixes.map(reload)); return true; }
  catch (e) { toast.error((e as Error).message); return false; }
}
