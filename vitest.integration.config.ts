import { defineConfig } from "vitest/config"

// Runs the built provider inside Medusa's Payment Module against Postgres
// (DB_HOST, DB_USERNAME, DB_PASSWORD; database "medusa-payment-integration-1").
export default defineConfig({
  test: { include: ["integration-tests/**/*.spec.ts"], globals: true, testTimeout: 60_000, hookTimeout: 120_000, fileParallelism: false },
})
