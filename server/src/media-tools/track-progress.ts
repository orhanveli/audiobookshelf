// Legacy objects/TrackProgressMonitor.js: same callbacks and arithmetic (percent of the total duration per track).
export class TrackProgressMonitor {
  private readonly totalDuration: number
  private readonly numTracks: number
  private currentTrackIndex = -1
  private cummulativeProgress = 0
  private currentTrackPercentage = 0
  private currentTrackProgress = 0
  private allTracksFinished = false

  constructor(
    private readonly trackDurations: number[],
    private readonly onTrackStarted: (i: number) => void,
    private readonly onProgress: (i: number, progressInTrack: number, totalProgress: number) => void,
    private readonly onTrackFinished: (i: number) => void
  ) {
    this.totalDuration = trackDurations.reduce((total, duration) => total + duration, 0)
    this.numTracks = trackDurations.length
    this.moveToNextTrack()
  }

  private outsideCurrentTrack(progress: number): boolean {
    this.currentTrackProgress = progress - this.cummulativeProgress
    return this.currentTrackProgress >= this.currentTrackPercentage
  }

  private moveToNextTrack() {
    if (this.currentTrackIndex >= 0) this.onTrackFinished(this.currentTrackIndex)
    this.currentTrackIndex++
    this.cummulativeProgress += this.currentTrackPercentage
    if (this.currentTrackIndex >= this.numTracks) {
      this.allTracksFinished = true
      return
    }
    this.currentTrackPercentage = (this.trackDurations[this.currentTrackIndex]! / this.totalDuration) * 100
    this.onTrackStarted(this.currentTrackIndex)
  }

  /** @param totalProgress percent */
  update(totalProgress: number): void {
    while (this.outsideCurrentTrack(totalProgress) && !this.allTracksFinished) this.moveToNextTrack()
    if (!this.allTracksFinished) this.onProgress(this.currentTrackIndex, (this.currentTrackProgress / this.currentTrackPercentage) * 100, totalProgress)
  }

  /** Forces every remaining track to finish. */
  finish(): void {
    this.update(101)
  }
}
