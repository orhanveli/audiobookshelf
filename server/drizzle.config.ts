import { defineConfig } from 'drizzle-kit'

// Only for `drizzle-kit pull` / studio against a COPY of a legacy DB. Never run push or generate:
// the schema is owned by the legacy migrations (migrationsMeta), see src/db/schema.
const url = process.env.DB_FILE
if (!url) {
  throw new Error('DB_FILE is not set. Point it at a COPY of a legacy absdatabase.sqlite, e.g. DB_FILE=/private/tmp/copy.sqlite bunx drizzle-kit pull')
}

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/db/schema/index.ts',
  dbCredentials: { url }
})
