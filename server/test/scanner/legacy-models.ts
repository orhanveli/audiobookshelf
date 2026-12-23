// Legacy's Sequelize models on an unused in-memory database: instances with real change tracking, no query is ever run.
const LEGACY = '../../../legacy'
const { Sequelize } = (await import(`${LEGACY}/node_modules/sequelize`)).default
const sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
for (const name of ['Library', 'LibraryFolder', 'Book', 'Podcast', 'LibraryItem']) (await import(`${LEGACY}/server/models/${name}`)).default.init(sequelize)

export interface LegacyInstance {
  [column: string]: unknown
  save(): Promise<void>
  toJSON(): Record<string, unknown>
}

/** The instance legacy has after loading `row` (column values already parsed). */
export function legacyInstance(model: 'library' | 'libraryItem', row: object, include: string[] = []): LegacyInstance {
  return sequelize.models[model].build(structuredClone(row), { isNewRecord: false, raw: true, include: include.map((name) => sequelize.models[name]) })
}
