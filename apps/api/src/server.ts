import { env } from "./lib/env.js";
import { buildApp } from "./app.js";
import { migrate } from "./db/migrate.js";
import { pool } from "./db/pool.js";
import { seed } from "./db/seed.js";

await migrate();
if (env.DEMO_DATA === "on" && (await seed())) console.log("loaded demo data (admin@enterpriseflow.dev, password enterpriseflow-demo)");

const app = await buildApp();
await app.listen({ port: env.PORT, host: process.env.HOST ?? "127.0.0.1" });

for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, async () => {
    setTimeout(() => process.exit(1), 10_000).unref();
    await app.close();
    await pool.end();
    process.exit(0);
  });
