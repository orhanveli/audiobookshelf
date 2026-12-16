import { defineConfig } from 'drizzle-kit'
export default defineConfig({
  dialect: 'sqlite',
  out: './drizzle',
  dbCredentials: { url: './data/spike.sqlite' }
})
