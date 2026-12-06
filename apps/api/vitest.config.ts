import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgresql://enterpriseflow@127.0.0.1:55435/enterpriseflow_test",
      DEMO_DATA: "off",
      LOGIN_RATE_LIMIT: "1000",
    },
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
