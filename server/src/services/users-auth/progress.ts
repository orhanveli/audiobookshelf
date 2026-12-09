import { eq } from 'drizzle-orm'
import type { Db } from '../../db'
import { mediaProgresses } from '../../db/schema'

/**
 * Progress writes of `/me` that are not the upsert: legacy `MediaProgress.removeById` and the continue-listening hide. The upsert
 * (`User.createUpdateMediaProgressFromPayload`) is the shared `createUpdateMediaProgress` (`services/media-progress.ts`, P2-R27).
 */
export class ProgressService {
  constructor(private readonly deps: { db: Db }) {}

  /** Legacy `MediaProgress.removeById`. */
  remove(id: string): void {
    this.deps.db.transaction((tx) => tx.delete(mediaProgresses).where(eq(mediaProgresses.id, id)).run(), { behavior: 'immediate' })
  }

  /** `mediaProgress.hideFromContinueListening = true; save()`. */
  hideFromContinueListening(id: string): void {
    this.deps.db.transaction((tx) => tx.update(mediaProgresses).set({ hideFromContinueListening: true, updatedAt: new Date() }).where(eq(mediaProgresses.id, id)).run(), { behavior: 'immediate' })
  }
}
