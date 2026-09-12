import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./drizzle-postgres",
  schema: "./db/schema.postgres.ts",
  dialect: "postgresql",
  dbCredentials: process.env.STAGING_DATABASE_URL ? { url: process.env.STAGING_DATABASE_URL } : undefined,
});
