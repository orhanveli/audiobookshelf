import { defineConfig } from 'drizzle-kit'

// Only for `drizzle-kit pull` / studio against a COPY of a legacy DB. Never run push or generate:
// the schema is owned by the legacy migrations (migrationsMeta), see src/db/schema.
export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema/index.ts',
  dbCredentials: { url: process.env.DB_FILE ?? './test/fixtures/db-2.38.sqlite' }
})
