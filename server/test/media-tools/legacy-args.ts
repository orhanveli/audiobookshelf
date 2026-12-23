// Records the ffmpeg argument lists legacy's fluent-ffmpeg commands would run, without running ffmpeg.
const FfmpegCommand = (await import('../../../legacy/server/libs/fluentFfmpeg')).default as unknown as {
  prototype: { run(): void; _getArguments(): string[]; emit(event: string, ...args: unknown[]): boolean }
}

/**
 * Runs `run` with `FfmpegCommand.prototype.run` patched: each command pushes its `_getArguments()` and emits `end` asynchronously
 * (as a finished ffmpeg would), then the original `run` is restored. Resolves the recorded lists in call order.
 */
export async function recordLegacyFfmpeg(run: () => Promise<unknown> | void): Promise<string[][]> {
  const recorded: string[][] = []
  const original = FfmpegCommand.prototype.run
  FfmpegCommand.prototype.run = function (this: typeof FfmpegCommand.prototype) {
    recorded.push(this._getArguments())
    setTimeout(() => this.emit('end', '', ''), 0)
  }
  try {
    await run()
  } finally {
    FfmpegCommand.prototype.run = original
  }
  return recorded
}
