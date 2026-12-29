import { Pool } from "pg";
import { poolMaximum } from "../../../deploy/web-process-options.mjs";
import { getDatabaseUrl } from "../env";

const dbGlobal = globalThis as typeof globalThis & { wmsPool?: Pool };

function positiveTimeoutMs(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 500 && parsed <= max ? parsed : fallback;
}

export function getPool(): Pool {
  if (!dbGlobal.wmsPool) {
    dbGlobal.wmsPool = new Pool({
      connectionString: getDatabaseUrl(),
      max: poolMaximum(),
      connectionTimeoutMillis: positiveTimeoutMs(process.env.WMS_DB_CONNECT_TIMEOUT_MS, 5000, 30000),
      idleTimeoutMillis: 10000,
      statement_timeout: positiveTimeoutMs(process.env.WMS_DB_STATEMENT_TIMEOUT_MS, 3000, 30000),
    });
    // An idle client error must not terminate the application process.
    dbGlobal.wmsPool.on("error", () => console.error("An idle database connection failed."));
  }
  return dbGlobal.wmsPool;
}
