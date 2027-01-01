/** Finds the real reason behind a database error, which Drizzle wraps in "Failed query". Never includes the connection string. */
export function dbErrorReason(err: unknown): string {
  let e = err as Error & { code?: string; errors?: Error[] };
  // Node tries every address of a host and bundles the failures together.
  for (let i = 0; i < 5 && (e?.cause || e?.errors?.length); i++) e = (e.cause ?? e.errors![0]) as typeof e;
  return [e?.code, e?.message].filter(Boolean).join(": ") || String(err);
}

/** What to change, for the mistakes people actually make with hosted databases. */
export function dbErrorHint(err: unknown, url = process.env.DATABASE_URL ?? ""): string | undefined {
  const reason = dbErrorReason(err);
  if (/\[|\]/.test(url.split("@")[0]) || /YOUR-/i.test(url)) return "DATABASE_URL still contains [brackets] or a placeholder. Replace all of it, brackets included, with the database password.";
  if (/\.supabase\.co(:|\/)/.test(url) && /ENETUNREACH|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT|EADDRNOTAVAIL|timeout/i.test(reason))
    return "DATABASE_URL is Supabase's direct connection, which needs IPv6. Use the Session pooler link (pooler.supabase.com, port 5432).";
  if (/28P01|password authentication failed|SASL/i.test(reason)) return "The password in DATABASE_URL is wrong, or has symbols that must be percent-encoded. A password of only letters and numbers avoids that.";
  if (/tenant.*not found|user not found/i.test(reason)) return "The username or pooler address is wrong. For Supabase's pooler the username is postgres.<project-ref>. Copy the whole link again.";
  if (/Invalid URL|ERR_INVALID_URL|searchParams/i.test(reason)) return "DATABASE_URL isn't a valid link. Check for spaces, quotes or symbols in the password.";
  if (/ENOTFOUND|EAI_AGAIN/.test(reason)) return "The host in DATABASE_URL doesn't exist. Check it was copied in full.";
  if (/ECONNREFUSED/.test(reason)) return "Nothing is listening at the address in DATABASE_URL. Check the host and port, and that the database is running.";
  if (/SSL|TLS|certificate/i.test(reason)) return "Set DATABASE_SSL=true for a hosted database, or false for a local one.";
  if (/42501|permission denied/i.test(reason)) return "This database user isn't allowed to create tables.";
  return undefined;
}
