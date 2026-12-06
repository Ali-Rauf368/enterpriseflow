import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(4200),
  DATABASE_URL: z.string().default("postgresql://enterpriseflow@127.0.0.1:55435/enterpriseflow"),
  JWT_SECRET: z.string().min(16).default("dev-only-secret-change-me-please"),
  WEB_ORIGIN: z.string().default("http://localhost:3200"),
  /** on: load demo data into an empty database */
  DEMO_DATA: z.enum(["on", "off"]).default("on"),
  LOG_LEVEL: z.string().default("info"),
});

export const env = schema.parse(process.env);
if (env.NODE_ENV === "production" && env.JWT_SECRET.startsWith("dev-only")) throw new Error("Set JWT_SECRET in production");
