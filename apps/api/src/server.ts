import { env } from "./lib/env.js";
import { buildApp } from "./app.js";
import { migrate } from "./db/migrate.js";
import { pool } from "./db/pool.js";
import { seed, DEMO_PASSWORD } from "./db/seed.js";
import { startJobWorker, stopJobWorker } from "./lib/jobs.js";

await migrate();
if (env.DEMO_DATA === "on" && (await seed())) console.log(`loaded demo data (admin@enterpriseflow.dev, password ${DEMO_PASSWORD})`);

const app = await buildApp();
await app.listen({ port: env.PORT, host: process.env.HOST ?? "127.0.0.1" });
// JOBS=off runs the API without the background worker (e.g. when workers are scaled separately)
if (process.env.JOBS !== "off") startJobWorker(Number(process.env.JOB_INTERVAL_MS ?? 15_000));

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, async () => {
    setTimeout(() => process.exit(1), 10_000).unref();
    stopJobWorker();
    await app.close();
    await pool.end();
    process.exit(0);
  });
