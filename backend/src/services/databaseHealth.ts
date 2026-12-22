import prisma from "../prisma";

/**
 * Cheap liveness probe for Postgres (#680): a `SELECT 1` round-trip is enough
 * to tell a reachable database from a dead connection, without touching any
 * application table. Callers cache the result for a few seconds (see the
 * TtlCache in app.ts) so a health poll every few seconds still puts only one
 * query on the database.
 *
 * Mirrors `checkSorobanRpc`: it never throws, and returns a discriminated
 * `status` so the health route can map it to an HTTP-agnostic state.
 */
export async function checkDatabase(): Promise<{ status: "ok" | "down"; latencyMs?: number }> {
  const startedAt = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { status: "ok", latencyMs: Date.now() - startedAt };
  } catch {
    return { status: "down" };
  }
}
