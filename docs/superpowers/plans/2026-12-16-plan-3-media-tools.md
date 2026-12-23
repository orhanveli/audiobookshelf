# Plan 3 · Area MT: Media tools (`TranscodePort`, `MediaToolsPort`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> Part of Plan 3. Read the index first: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints, Review Focus, rulings, branches, shared files), then the Interfaces blocks of `2026-12-16-plan-3-shared.md` (SH1 `PortContext` / `TaskPort`, SH3 `FfmpegRunner` / `rawProbe`, SH4 `BackgroundServices` / `createPorts`, SH5 `SocketCase`). One worker runs MT1–MT5 in order on `modernize/p3-media-tools`, branched from `feat/modernize-stack` after SH merged. Every task ends with `cd server && bun test` → pass, `bunx tsc --noEmit -p server` and `-p contract` → clean, `bun contract/src/run.ts` → all cases match, then its commit.

**Goal:** The Bun server transcodes HLS streams, merges a book into one m4b, embeds metadata into audio files, answers `ffprobe` and the ffmetadata object exactly as legacy 2.38 does, with every ffmpeg argument built as an array from validated values.

**Architecture:** Pure builders (`ffmetadata.ts`, `ffmpeg-helpers.ts`, `encode-options.ts`, `hls-playlist.ts`) produce file contents and argument arrays; their output is compared with legacy's fluent-ffmpeg `_getArguments()` for the same input. Three services own the long-running work: `AbMerge` (encode), `AudioMetadata` (embed queue), composed by `MediaToolsService` (= `MediaToolsPort`), and `TranscodeService` (= `TranscodePort`, one `Stream` per open session). They run ffmpeg only through `ctx.deps().media` (SH3 `FfmpegRunner`) and emit only through `ctx.ports().realtime` / `ctx.ports().tasks`.

**Tech Stack:** Bun 1.4.5, TypeScript strict, `bun test`, the SH3 runner (no new dependency; `libs/fluentFfmpeg` is not ported), the `contract/` HTTP and socket harness.

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` §5.2 (Background work), §5.6 (Socket contract). Legacy owned by this area: `objects/Stream.js`, `objects/TrackProgressMonitor.js`, `managers/AbMergeManager.js`, `managers/AudioMetadataManager.js`, `utils/ffmpegHelpers.js` (everything except `extractCoverArt` (SH3), `resizeImage` (Plan 2, `lib/image-resize.ts`) and `downloadPodcastEpisode` (PD)), `utils/generators/hlsPlaylistGenerator.js`, `fileUtils.isWritable` / `copyToExisting`, `PlaybackSessionManager.removeOrphanStreams` and the stream half of `startSession` / `removeSession`.

## Global Constraints

The index's Global Constraints apply unchanged. Area-specific, from the same sources:

- Every ffmpeg call goes through `FfmpegRunner.ffmpeg(args, opts)` with an array; no shell, no string splitting. An input path is always preceded by `-i`; output paths are built by the server (temp, cache, stream dirs), never taken from a request.
- Arguments, file contents (concat list, ffmetadata, HLS playlist) and socket payloads equal legacy's for the same input. Log lines keep legacy's text and prefixes (`[AbMergeManager]`, `[AudioMetadataManager]`, `[STREAM]`, `[ffmpegHelpers]`, `[PlaybackSessionManager]`).
- Paths: `join(config.metadataPath, 'cache/items')` for the item cache, `join(config.metadataPath, 'streams')` for HLS. Nothing else is read from env.
- Each service's `stop()` aborts its running children (`AbortSignal` passed to the runner), clears its intervals and timeouts, and resolves once every child has exited; it emits nothing (sockets stop first, SH4 order) and removes no file (legacy leaves outputs on exit; the next start's `removeOrphanStreams` cleans HLS dirs).
- Area files: `server/src/media-tools/**`, `server/test/media-tools/**`, `server/porting/media-tools.md` (created in MT1), `contract/sockets/media-tools.ts`, `contract/cases/p3-media-tools-*.ts`, `contract/fixtures/bin/slow-ffmpeg.sh`. Shared lines: `server/src/ports/real.ts` (the `transcode`, `mediaTools` port lines, the `streams` and `mediaTools` slots, one `useQueuedEmbedMetadata` registration), `server/src/lib/file-ops.ts` (MT1's `shared:` commit, P3-R17), `server/src/background.ts` (none: MT fills slots through `real.ts`). Plan 2 files touched, each named in its task: `services/playback/sessions.ts` (export `trackList`), `routes/public.ts` (redirect body), `server/porting/playback.md` (row removed).

## Area review focus

- **File and metadata text with `'`, `\`, `;`, `=`, `#`, newlines, unicode, spaces, a leading `-`** (book titles, chapter titles, track file names). Expected: concat list and ffmetadata byte-equal to legacy's, `-i` before every input, ffmpeg never sees a name as an option. Pinned in MT1 (`concatFileContent` / `generateFFMetadata` / `embedArgs` legacy-equality tests with such names, and one real embed on a file named `-it's ü #1.mp3`).
- **Hostile or odd `encode-m4b` query** (`codec=aac -y /tmp/x`, `codec=-f`, `bitrate[]=1&bitrate[]=2`, `channels[a]=1`, `bitrate=` empty, `codec[]=aac`). Expected: a value that is not a plain codec name, bitrate or channel count never reaches ffmpeg; the task fails as a legacy ffmpeg failure does (`Failed to merge audio files`); empty values take legacy's defaults; a one-element array works as in legacy. Pinned in MT2 (`validateEncodeOptions` table test and the service test asserting no ffmpeg spawn).
- **Server stopped during an encode, an embed or a transcode.** Expected: children killed, timers cleared, `stop()` resolves inside 2 s, nothing emitted. Pinned in MT2, MT3, MT4 `stop` tests and MT5's SIGTERM check.
- **Player seeks far ahead or back while transcoding, or two resets race.** Expected: legacy's reset thresholds (before `segmentStartNumber`, or more than 10 segments past the furthest), `already resetting` on the second, old ffmpeg killed before the new one starts, one child alive at a time. Pinned in MT4 (`checkSegmentNumberRequest` and reset tests).
- **Repeated tool requests**: embed of an item already queued or running, a batch containing one, cancel of an encode that just finished. Expected: legacy's 400 texts (routes, Plan 2) because `isEmbedding` / `isEncoding` answer exactly as legacy's lookups do; cancel after finish answers 404. Pinned in MT2 and MT3 (`isEncoding` true only while legacy's `pendingTasks` holds the task; `isEmbedding` true while queued or running).

---

## Interfaces

**MT1 produces** (`server/src/media-tools/`):

```ts
// ffmetadata.ts — legacy ffmpegHelpers.getFFMetadataObject / escapeFFMetadataValue / generateFFMetadata / writeFFMetadataFile
export type FFMetadataObject = Record<string, string>          // legacy key order; falsy values dropped
export function ffMetadataObject(item: LibraryItemExpanded, audioFilesLength: number): FFMetadataObject   // book items only (callers check)
export function escapeFFMetadataValue(value: string): string
export function generateFFMetadata(metadata: FFMetadataObject, chapters: ChapterObject[] | null): string
export function writeFFMetadataFile(metadata: FFMetadataObject, chapters: ChapterObject[] | null, path: string): Promise<boolean>

// ffmpeg-helpers.ts
export function escapeSingleQuotes(path: string): string
export interface ConcatTrack { index: number; duration: number; metadata: { path: string } }
/** Legacy `writeConcatFile`: the first included track's start time, or null when the write failed (logged). */
export function writeConcatFile(tracks: ConcatTrack[], outputPath: string, startTime?: number): Promise<number | null>
export function concatFileContent(tracks: ConcatTrack[], startTime?: number): { content: string; firstTrackStartTime: number }
export interface EmbedInput { audioFilePath: string; coverFilePath: string | null; metadataFilePath: string; track: number | null; mimeType: string | null }
/** `<dir>/<base>.tmp<ext>` (legacy `tempFilePath`). */
export function embedTempPath(audioFilePath: string): string
export function embedArgs(input: EmbedInput): string[]
/** Legacy fluent error text: `ffmpeg exited with code <n>: <extractError(last 100 stderr lines)>`, `ffmpeg was killed with signal SIGKILL`, or null on success. */
export function fluentErrorMessage(result: FfmpegResult, stderrLines: string[]): string | null
/** Legacy `addCoverAndMetadataToFile`: run, copy temp over the original, remove temp. Rejects `Error('FFMPEG_CANCELED')` when killed, `Error(fluentErrorMessage)` on failure. `durationSeconds` turns progress seconds into the percent legacy's callback gets. */
export function embedFile(runner: FfmpegRunner, input: EmbedInput, durationSeconds: number, onPercent: ((percent: number) => void) | null, signal?: AbortSignal): Promise<void>

// track-progress.ts — legacy objects/TrackProgressMonitor.js, same callbacks and arithmetic
export class TrackProgressMonitor {
  constructor(trackDurations: number[], onTrackStarted: (i: number) => void, onProgress: (i: number, progressInTrack: number, totalProgress: number) => void, onTrackFinished: (i: number) => void)
  update(totalProgress: number): void
  finish(): void
}

// server/src/lib/file-ops.ts — legacy fileUtils; MT1 Step 1 `shared:` commit (the scanner's cbr extractor uses isWritable, P3-R17)
export function isWritable(directory: string): Promise<boolean>
export function copyToExisting(src: string, dest: string): Promise<void>   // overwrites dest in place (keeps its inode and mode)

// media-tools-service.ts
export class MediaToolsService implements MediaToolsPort {
  constructor(ctx: PortContext)
  ffprobe(path: string): Promise<unknown>                 // MT1: legacy AudioFileScanner.probeAudioFile → rawProbe
  metadataObject(item: LibraryItemExpanded): Promise<unknown>   // MT1: ffMetadataObject(item, included audio files length)
  encodeM4b / cancelEncode / isEncoding                   // MT2 (delegates to AbMerge)
  embedMetadata / isEmbedding / queuedTaskData(): unknown[]   // MT3 (delegates to AudioMetadata)
  stop(): Promise<void>                                   // MT5: AbMerge.stop + AudioMetadata.stop
}
```

**MT2 produces:** `encode-options.ts`: `export interface EncodeOptions { bitrate: string; codec: string; channels: string }`, `export function validateEncodeOptions(options: Record<string, unknown>): EncodeOptions | null`; `ffmpeg-helpers.ts`: `export type MergeTrack = ConcatTrack & { metadata: { path: string; ext: string } }`, `mergeArgs(input: { tracks: MergeTrack[]; concatFilePath: string | null; outputFilePath: string; options: EncodeOptions }): string[]`, `mergeAudioFiles(runner: FfmpegRunner, tracks: MergeTrack[], duration: number, itemCachePath: string, outputFilePath: string, options: EncodeOptions, onPercent: ((p: number) => void) | null, signal?: AbortSignal): Promise<void>`; `ab-merge.ts`: `export class AbMerge { constructor(ctx: PortContext); startAudiobookMerge(userId: string, item: LibraryItemExpanded, options: Record<string, unknown>): Promise<void>; pendingTaskFor(libraryItemId: string): TaskHandle | null; cancelEncode(task: TaskHandle): Promise<void>; stop(): Promise<void> }`.

**MT3 produces:** `audio-metadata.ts`: `export class AudioMetadata { constructor(ctx: PortContext); updateMetadataForItem(userId: string, item: LibraryItemExpanded, options: { forceEmbedChapters?: unknown; backup?: unknown }): void; isQueuedOrProcessing(libraryItemId: string): boolean; queuedTaskData(): unknown[]; stop(): Promise<void> }`.

**MT4 produces:** `hls-playlist.ts`: `export function hlsPlaylist(segmentName: string, duration: number, segmentLength: number, segmentType: 'mpegts' | 'fmp4'): string`; `ffmpeg-helpers.ts`: `streamAudioCodec(forceAAC: boolean, mimeType: string | null, codec: string | null): 'copy' | 'aac'`, `streamArgs(input: { concatFilePath: string; adjustedStartTime: number; trackStartTime: number; isDev: boolean; audioCodec: 'copy' | 'aac'; firstTrack: { codec: string | null; bitRate: number | null; channels: number | null } | null; segmentStartNumber: number; streamPath: string; finalPlaylistPath: string }): string[]`; `stream.ts`: `export class Stream implements StreamHandle` (below); `transcode-service.ts`: `export class TranscodeService implements TranscodePort { constructor(ctx: PortContext); openStream(session, startTime): Promise<StreamHandle>; getStream(id): StreamHandle | null; closeStream(id): Promise<void>; removeOrphanStreams(): Promise<void>; stop(): Promise<void> }`.

```ts
export class Stream implements StreamHandle {
  constructor(ctx: PortContext, session: OpenPlaybackSession, item: LibraryItemExpanded, streamsPath: string, startTime: number)
  readonly id: string; isResetting: boolean
  readonly clientPlaylistUri: string            // `/hls/<id>/output.m3u8` (no base path, as legacy)
  onClosed: (() => void) | null                 // legacy `stream.on('closed')`
  generatePlaylist(): Promise<string>
  start(): Promise<void>
  checkSegmentNumberRequest(n: number): Promise<number | null>   // legacy `false` → null
  reset(time: number): Promise<void>
  close(errorMessage?: string | null): Promise<void>
  /** Shutdown only: kill the child, clear timers; no event, no file removed. */
  stop(): Promise<void>
  toJSON(): Record<string, unknown>             // legacy `Stream.toJSON()` keys in order
}
```

**Consumes:** `PortContext` (SH1: `config`, `libraryItems`, `ports()`, `deps()`); `TaskPort.createAndAddTask`, `createTask`, `addTask`, `taskFinished`, `useQueuedEmbedMetadata`, `TaskHandle.id` / `data` / `setFailed` / `setFinished` (SH1); `ctx.deps().media: FfmpegRunner` with `ffmpeg(args, { signal, onStderrLine, onProgress, onStart })` and `FfmpegResult { code, killed, stderrTail }` (SH3); `rawProbe(runner, file)` (SH3); `BackgroundService`, `idleService`, `createPorts` (SH4); `SocketCase` (SH5); Plan 2: `bookIncludedAudioFiles`, `bookAuthorName` (`serializers/book.ts`), `isPodcastMedia` (`services/library-items.ts`), `libraryItemToOldJSONExpanded`, `podcastEpisodeToOldJSONExpanded`, `audioTrackFromStream` (already used by sessions), `expressRedirect` (`http/oidc-cookies.ts`), `ctx.deps().areas.playback.playbackSessions.sessions`.

---

### Task MT1: Building blocks, `ffprobe`, `metadataObject`

**Files:**
- Create: `server/src/lib/file-ops.ts` + `server/test/lib/file-ops.test.ts` (Step 1, `shared:`), `server/src/media-tools/ffmetadata.ts`, `ffmpeg-helpers.ts`, `track-progress.ts`, `media-tools-service.ts`; `server/test/media-tools/ffmetadata.test.ts`, `ffmpeg-helpers.test.ts`, `track-progress.test.ts`, `media-tools-service.test.ts`, `server/test/media-tools/legacy-args.ts` (test helper, below); `server/porting/media-tools.md`; `contract/cases/p3-media-tools-items.ts`
- Modify: `server/src/ports/real.ts` (`mediaTools:` line → `new MediaToolsService(ctx)`), `contract/cases/pending/plan3/items.ts` (remove the two MT entries)

- [ ] **Step 1: `shared:` commit first** (SC1.2 waits for it): `server/test/lib/file-ops.test.ts` — `isWritable` equals legacy `fileUtils.isWritable` for a writable temp dir, a `0o555` dir (skipped as root) and a missing dir; `copyToExisting(src, dest)` overwrites `dest`'s bytes, keeps `dest`'s inode and mode, and rejects like legacy for a missing `src`. Run → FAIL; implement `lib/file-ops.ts` as a line-for-line port (`fileUtils.js:468-483`, `:556-589`); run → PASS. Commit only those two files: `shared: isWritable and copyToExisting from legacy fileUtils`; push; tell the coordinator the hash.
- [ ] **Step 2: Legacy argument recorder.** `server/test/media-tools/legacy-args.ts` exports `recordLegacyFfmpeg(run: () => Promise<unknown> | void): Promise<string[][]>`: patches `FfmpegCommand.prototype.run` of `legacy/server/libs/fluentFfmpeg` to push `this._getArguments()` and emit `end` asynchronously, restores it afterwards. Legacy deps come from `cd legacy && npm ci` (CLAUDE.md).
- [ ] **Step 3: Write the failing tests.**
  - `ffmetadata.test.ts`: `ffMetadataObject` deep-equals (keys in order) legacy `getFFMetadataObject` on a legacy-shaped copy of the fixture items Book Solo and Book 1 and on a book with subtitle, two series (one without sequence), no genres, no publisher; `generateFFMetadata` equals legacy's string for metadata values and chapter titles containing `;`, `=`, `#`, `\`, `\n`, unicode, and `chapters: null`; `writeFFMetadataFile` into a missing dir → `false`.
  - `ffmpeg-helpers.test.ts`: `concatFileContent` equals the file legacy `writeConcatFile` writes for tracks named `it's.mp3`, `-lead.mp3`, `ü #1.mp3`, with `startTime` 0, inside track 2, and past the end, and the same `firstTrackStartTime`; `embedArgs` equals `recordLegacyFfmpeg(() => addCoverAndMetadataToFile(...))` for mp4 + jpg cover, mp3 + webp cover, no cover, `track` null / NaN / 3, `mimeType` null; `fluentErrorMessage` for code 1 with stderr ending `[aac @ 0x1] x` then `Error opening output files` → `ffmpeg exited with code 1: Error opening output files`, for `killed` → `ffmpeg was killed with signal SIGKILL`, for code 0 → null; `embedFile` on a copy of SH3's `tiny.mp3` renamed `-it's ü #1.mp3` with a 16×16 jpg cover: resolves, the file keeps its inode, `rawProbe` shows the ffmetadata title and an attached picture, no `.tmp` file left; `embedFile` aborted → rejects `FFMPEG_CANCELED`.
  - `track-progress.test.ts`: durations `[10, 30, 60]`, updates `5, 40, 101` → the exact callback sequence legacy's class produces for the same calls (run both, compare recorded arrays).
  - `media-tools-service.test.ts`: `ffprobe(<tiny-chapters.m4b>)` deep-equals legacy `prober.rawProbe` of the same file; `metadataObject(fixture Book Solo)` equals `ffMetadataObject(item, 1)`.
- [ ] **Step 4: Run** `cd server && bun test test/media-tools` → FAIL (modules missing).
- [ ] **Step 5: Implement** the MT1 Interfaces. `embedFile` keeps its own 100-line stderr ring through `onStderrLine` for `fluentErrorMessage` (fluent keeps 100; the runner's `stderrTail` keeps 20) and calls `onPercent(seconds / durationSeconds * 100)` only when that is truthy, as legacy calls back only with a truthy `percent`. `ffprobe` logs `[AudioFileScanner] Running ffprobe for audio file at "<path>"` at debug, then `rawProbe(ctx.deps().media, path)`. Replace the `mediaTools:` line in `real.ts`; the members MT2/MT3 implement delegate to the no-op behaviour until then (`isEncoding`/`isEmbedding` → false, `encodeM4b`/`embedMetadata` → nothing).
- [ ] **Step 6: Contract cases.** Move `items: ffprobe the Book Solo m4b as admin` and `items: metadata object of Book Solo as admin` into `contract/cases/p3-media-tools-items.ts` (`export const cases: ContractCase[]`, the same DB lookups), delete them from `pending/plan3/items.ts`. `bun contract/src/run.ts --case 'items: ffprobe'` and `--case 'items: metadata object'` → match.
- [ ] **Step 7: Porting file.** `server/porting/media-tools.md` with the house table header (copy `server/porting/playback.md`'s) and its first row: embed progress percent is computed from the known track duration, legacy from the duration fluent parses from ffmpeg's stderr (same value for `-c copy`; no client reads it beyond the progress bar).
- [ ] **Step 8: Gates** (header of this file) → pass. **Commit** `feat(server): media tools building blocks, ffprobe and metadata object`

### Task MT2: m4b encode (security: validated encode options)

**Files:**
- Create: `server/src/media-tools/encode-options.ts`, `ab-merge.ts`, `server/test/media-tools/encode-options.test.ts`, `ab-merge.test.ts`, `contract/cases/p3-media-tools-tools.ts`, `contract/sockets/media-tools.ts`, `contract/fixtures/bin/slow-ffmpeg.sh`
- Modify: `ffmpeg-helpers.ts` (`mergeArgs`, `mergeAudioFiles`), `media-tools-service.ts`, `server/src/routes/api/admin.ts` (the `CARRY Plan 3` comment above `encodeM4b` becomes `// Values are validated in MediaToolsService.encodeM4b (validateEncodeOptions).`), `contract/cases/pending/plan3/admin.ts` (remove the two encode entries), `server/porting/media-tools.md`

- [ ] **Step 1: Write the failing validation test** (`encode-options.test.ts`, one `test.each` table, input → output):
  - `{}` → `{ bitrate: '128k', codec: 'aac', channels: '2' }` (legacy defaults); `{ bitrate: '', codec: '', channels: '' }` → the same.
  - `{ bitrate: '64k', codec: 'opus', channels: '1' }`, `{ codec: 'libfdk_aac' }`, `{ codec: 'copy' }`, `{ bitrate: '1.5M' }`, `{ bitrate: '96000' }` → accepted, as sent.
  - `{ codec: ['aac'] }` → codec `'aac'` (legacy's template literal turns a one-element array into its string).
  - Rejected (`null`): `codec: 'aac -y /tmp/x'`, `codec: '-f'`, `codec: 'a;b'`, `codec: ['a', 'b']`, `codec: { x: '1' }`, `bitrate: '128k -y'`, `bitrate: '-1'`, `bitrate: ['1', '2']`, `channels: '2 -y'`, `channels: '-2'`, `channels: '123'`.
  Patterns after `String(value)`: codec `^[A-Za-z0-9][A-Za-z0-9_.-]*$`, bitrate `^\d+(\.\d+)?[kKmM]?$`, channels `^\d{1,2}$`.
- [ ] **Step 2: Write the failing merge tests.** `ffmpeg-helpers.test.ts` gains: `mergeArgs` equals `recordLegacyFfmpeg(() => mergeAudioFiles(...))` for one m4b track, one mp3 track, two mp3 tracks (concat), with defaults and with `{ bitrate: '64k', codec: 'opus', channels: '1' }`. `ab-merge.test.ts` (PortContext with recording ports, a temp metadata dir, SH3 `tiny.mp3` copied twice as a two-track fixture book):
  - `encode merges two tracks into <dir>/<base>.m4b and backs up the originals` (m4b `rawProbe`: one audio stream, `format.tags.title` from the ffmetadata, chapters as the item's; originals in `cache/items/<id>/`; first track copied, second moved).
  - `events in legacy order`: `task_started` (via `tasks.createAndAddTask` with `encode-m4b`, `Encoding M4b`/`MessageTaskEncodingM4b`, the description with `subs: [title]`, `showSuccess: false`, the task data keys in legacy order), `track_started`/`track_progress`/`task_progress`/`track_finished` (admin, legacy payloads), `taskFinished` with `isFailed: false`.
  - `isEncoding is false until the ffmetadata file is written, then true until the task finishes`.
  - `invalid options fail the task without spawning ffmpeg`: `{ codec: 'aac -y /tmp/x' }` → `setFailed({ text: 'Failed to merge audio files', key: 'MessageTaskFailedToMergeAudioFiles' })`, the temp m4b and ffmetadata removed, `runner.ffmpeg` never called (spy), the originals untouched.
  - `unwritable target dir fails with Target directory is not writable` (chmod 0o555 temp dir; skipped as root).
  - `cancelEncode aborts ffmpeg, fails with Task canceled by user, removes temp files, then taskFinished` and `stop aborts a running merge, resolves within 2 s, emits nothing after`: both with a hanging fake runner (`ffmpeg(args, opts)` resolves `{ code: null, killed: true, stderrTail: [] }` only when `opts.signal` aborts), so the timing is deterministic; real child killing is SH3's runner test and MT5's SIGTERM check.
- [ ] **Step 3: Run** `cd server && bun test test/media-tools` → FAIL.
- [ ] **Step 4: Implement** `validateEncodeOptions`, `mergeArgs`, `mergeAudioFiles` (concat file `files.txt` in the item cache dir, removed on end and on error; progress percent `seconds / duration * 100` as legacy computes it from `timemark`), `AbMerge` as a line-for-line port of `AbMergeManager.js` (same task strings, same file moves: `copy` for index 0, `rename`-or-copy for the rest with overwrite, `copyToExisting` then rename to the target), and `MediaToolsService.encodeM4b` / `cancelEncode` / `isEncoding` (`pendingTaskFor(id) !== null`). Validation runs where legacy calls `mergeAudioFiles`: `null` → `logger.error('[AbMergeManager] mergeAudioFiles failed', new Error('Invalid encode options'))` and the same failure branch as a rejected merge. The task's `data.encodeOptions` keeps the options as sent (legacy). The running child is held by an `AbortController` per task, never in `task.data`. `removeTask` awaits the aborted run instead of legacy's fixed 500 ms sleep.
- [ ] **Step 5: Contract.** `contract/fixtures/bin/slow-ffmpeg.sh` (mode 755): `#!/bin/sh`, sleeps 5 s only when the arguments contain `-acodec` (the merge), then `exec ffmpeg "$@"`; everything else (`-version`, embed, transcode) passes straight through. `contract/cases/p3-media-tools-tools.ts`: `tools: encode as admin` moved from pending. `contract/sockets/media-tools.ts` (`export const socketCases: SocketCase[]`):
  - `sockets: media-tools encode m4b`: client `admin`; steps `connect`, `http` POST encode Book Solo, `waitFor task_finished` (30 000 ms); `record` `task_started`, `track_started`, `track_finished`, `task_finished` (progress events depend on ffmpeg timing); `allow` the task `id`, `startedAt`, `finishedAt` pointers.
  - `sockets: media-tools cancel encode` (replaces the pending HTTP case `tools: cancel a running encode`, whose 200/404 depends on timing): `env: { FFMPEG_PATH: <abs path of slow-ffmpeg.sh> }`; steps `connect`, `http` POST encode, `waitFor track_started`, `http` DELETE encode, `waitFor task_finished`; same `record`/`allow`. Delete both encode entries from `pending/plan3/admin.ts`.
  Run `bun contract/src/run.ts --case 'sockets: media-tools'` and `--case 'tools: encode'`. **Stop rule:** legacy's `task_finished` on cancel serialises `task.data.ffmpeg` (a live fluent command). If legacy's transcript shows that key, add the pointer to `allow` with the reason and a porting row (internal object, no client reads it). If legacy emits no `task_finished` or its process exits (the serialisation throws, `Server.js:249` exits on unhandled rejections), stop and report to the coordinator: that needs a Plan 3 ruling (port the missing event, or emit it) before the case can match.
- [ ] **Step 6: Porting rows** (`server/porting/media-tools.md`): encode option validation (security; fixed; pinned by `encode-options.test.ts` and the invalid-options service test); cancel awaits the child's exit instead of sleeping 500 ms; the cancel HTTP case became a socket case (why).
- [ ] **Step 7: Gates** → pass. **Commit** `feat(server): m4b encode with validated encode options (MediaToolsPort)`

### Task MT3: Embed metadata queue

**Files:**
- Create: `server/src/media-tools/audio-metadata.ts`, `server/test/media-tools/audio-metadata.test.ts`
- Modify: `media-tools-service.ts`, `server/src/ports/real.ts` (after the `mediaTools` line: `tasks.useQueuedEmbedMetadata(() => mediaTools.queuedTaskData())` on the `TaskService` instance `createPorts` holds), `contract/cases/p3-media-tools-tools.ts`, `contract/sockets/media-tools.ts`, `contract/cases/pending/plan3/admin.ts` (remove the two embed entries)

- [ ] **Step 1: Write the failing tests** (`audio-metadata.test.ts`, recording ports, temp copies of SH3's `tiny.mp3` as a two-file book and `tiny-chapters.m4b` as a one-file book):
  - `one-file book: chapters written; two-file book: chapters only with forceEmbedChapters` (`rawProbe` of the results).
  - `batch of two: first runs, second queued`: `metadata_embed_queue_update { libraryItemId, queued: true }` through `adminEmitter`, `queuedTaskData()` → `[second.data]`, `isQueuedOrProcessing` true for both; after the first finishes `metadata_embed_queue_update { …, queued: false }` through `emitter` (all users, as legacy), then the second runs.
  - `task strings and data keys in legacy order` (`embed-metadata`, `Embedding Metadata` / `MessageTaskEmbeddingMetadata`, data `libraryItemId, libraryItemDir, userId, audioFiles[{ index, ino, filename, path, cachePath, duration }], coverPath, metadataObject, itemCachePath, chapters, mimeType, options{ forceEmbedChapters, backupFiles }, duration`); the task is created with `tasks.createTask` and listed with `tasks.addTask` only when it runs.
  - `mixed mime types → mimeType null`; `backup copies each file to the cache dir and keeps it`; `without backup a cache dir it created is removed, else only ffmetadata.txt`.
  - Failure texts, each followed by `taskFinished` and the next queued task starting: not-writable dir, not-writable file (`Audio file "<name>" is not writable`, `subs`), failed ffmetadata write, a failing embed (`Failed to embed metadata in file "<name>"`).
  - `stop aborts the running embed (hanging fake runner, as MT2), drops the queue, emits nothing`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `AudioMetadata` line for line from `AudioMetadataManager.js` (`MAX_CONCURRENT_TASKS = 1`; the queue check is synchronous, so a batch is deterministic), and `MediaToolsService.embedMetadata` (`for (const item of items) audioMetadata.updateMetadataForItem(user.id, item, options)`, as `handleBatchEmbed`), `isEmbedding`, `queuedTaskData`. Register `useQueuedEmbedMetadata` in `real.ts`.
- [ ] **Step 4: Contract.** Move `tools: embed as admin` and `tools: batch embed as admin` into `p3-media-tools-tools.ts`. Add `sockets: media-tools embed queue`: client `admin`; `http` POST `/api/tools/batch/embed-metadata?backup=1` with Book 1 and Book Solo, `waitFor task_finished` twice (60 000 ms); `record` `metadata_embed_queue_update`, `task_started`, `track_started`, `track_finished`, `task_finished`; `allow` ids and times. Run `--case 'tools: '` and `--case 'sockets: media-tools'` → match.
- [ ] **Step 5: Gates** → pass. **Commit** `feat(server): embed metadata queue (MediaToolsPort)`

### Task MT4: HLS transcode (`TranscodePort`) and orphan stream cleanup

**Files:**
- Create: `server/src/media-tools/hls-playlist.ts`, `stream.ts`, `transcode-service.ts`, `server/test/media-tools/hls-playlist.test.ts`, `stream.test.ts`, `transcode-service.test.ts`, `contract/cases/p3-media-tools-playback.ts`
- Modify: `ffmpeg-helpers.ts` (`streamAudioCodec`, `streamArgs`), `server/src/services/playback/sessions.ts` (`export` on `trackList`, nothing else), `server/src/routes/public.ts` (transcode track redirect → `expressRedirect(c, url)`, the `shortcut:` comment removed), `server/porting/playback.md` (the "Transcode track redirect" row removed), `server/src/ports/real.ts` (`transcode:` line and `streams:` slot), `contract/sockets/media-tools.ts`, `contract/cases/pending/plan3/playback.ts` (`git rm` once empty)

- [ ] **Step 1: Write the failing tests.**
  - `hls-playlist.test.ts`: equals legacy `getPlaylistStr` output (read through the module's written file) for durations 0, 6, 6.5, 3600.25 with `mpegts`.
  - `ffmpeg-helpers.test.ts` gains: `streamAudioCodec` → `'aac'` for each mime type in legacy's `mimeTypesToForceAAC` and each codec in `codecsToForceAAC`, and for `forceAAC`, else `'copy'`; `streamArgs` equals the arguments legacy `Stream.start()` records (`recordLegacyFfmpeg`, a legacy `Stream` built on a plain object with `media.getPlaybackTitle`, `media.getPlaybackDuration`, `getTrackList`, `isPodcast`) for: start 0; start 95 s inside track 2 (`-ss` rounded to 0.1 s, `-noaccurate_seek`); an `ac3` first track with `bitRate` and `channels`; `NODE_ENV=production` and development (`-loglevel error` / `warning`).
  - `stream.test.ts` (real ffmpeg, recording realtime, the session's user id `u1`):
    - `start emits stream_progress 0% at ffmpeg start, writes output-0.ts, then stream_open with toJSON and stream_ready` (`clientEmitter('u1', …)`; `toJSON` keys `id, userId, libraryItem, episode, segmentLength, playlistPath, clientPlaylistUri, startTime, segmentStartNumber, isTranscodeComplete`).
      Note (after MT4): legacy sends `stream_ready` only from a check loop that starts after ffmpeg has ended, so after a reset and not after a normal start. The port follows legacy, so this test expects no `stream_ready`.
    - `checkSegmentNumberRequest`: before `segmentStartNumber` → resets at `segStart - 30` and answers `segStart`; more than 10 past `furthestSegmentCreated` → same; otherwise null; after transcode complete → null.
    - `reset while resetting logs already resetting and starts nothing`; `reset kills the old child before starting the new one` (runner spy: never two live children).
    - `copy failing with exit code 1 on an m4b retries with aac once` (a fake runner answering code 1 with stderr `Error while decoding`); `with No such file or directory it closes with stream_error { id, error }` (trimmed fluent message).
    - `close removes the stream dir, emits stream_closed with the id, calls onClosed`; `close with a message emits stream_error instead`.
    - `stop kills the child and clears the loop and the isResetting timeout; no event; dir kept`.
  - `transcode-service.test.ts`: `openStream` writes the playlist, starts the transcode, answers a handle whose `clientPlaylistUri` is `/hls/<session id>/output.m3u8`; when the stream closes the session's `stream` becomes null; `getStream`/`closeStream` by id; `removeOrphanStreams` deletes uuid-v4 dirs with no open session, keeps a dir of an open session and a non-uuid dir, and rejects with `[PlaybackSessionManager] Failed to create streams directory at "<path>"` when the dir cannot be made; `stop` stops every open stream.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `hlsPlaylist`, `streamAudioCodec`, `streamArgs`, `Stream` (a port of `objects/Stream.js`: tracks from `trackList(item, session.episodeId)`, title `session.displayTitle`, duration `session.duration`, `loglevel` from `config.isDev`, the 2 s `checkFiles` interval, the `isResetting` timeout 500 ms / 3000 ms with AAC, `onStart` from the runner for fluent's `start`, every stderr line logged at info as legacy, `waitCancelTranscode` as 20 × 500 ms polls of "child exited"), and `TranscodeService` (`openStream`: load the item with `ctx.libraryItems.getExpandedById(session.libraryItemId)`, `new Stream`, `await generatePlaylist()`, `void start()`, `onClosed` sets `session.stream = null` and drops the map entry; `removeOrphanStreams` reads `ctx.deps().areas.playback.playbackSessions.sessions`). `real.ts`: `transcode:` → the `TranscodeService`; `streams:` slot → `{ start: () => transcode.removeOrphanStreams(), stop: idleService.stop }` (legacy runs it at `Server.init`; its stop is the `mediaTools` slot's, MT5).
- [ ] **Step 4: Redirect body.** `routes/public.ts` answers the transcode track redirect with `expressRedirect(c, audioTrack.contentUrl)` (Express's `Found. Redirecting to …` body for the request's `Accept`); remove the row from `server/porting/playback.md`.
- [ ] **Step 5: Contract.** Move all seven cases of `pending/plan3/playback.ts` into `contract/cases/p3-media-tools-playback.ts` unchanged (same `pairGroup`, `capture`, `allow`, `headerMasks`); `git rm` the pending file. Add `sockets: media-tools transcode stream`: client `user` (default mount and transport); `http` POST play Book Solo with `deviceInfo.deviceId: 'contract-stream'`, `waitFor stream_open` (10 000 ms), `http` the same play again (legacy closes the device's open session first), `waitFor stream_closed`; `record` `stream_open`, `stream_closed`; `allow` the session ids. Run `--case 'play: '`, `--case 'hls: live'`, `--case 'sockets: media-tools'` → match. If `hls: live stream segment` differs because one server had not written `output-0.ts` yet, report it as a `shared:` need (a per-case delay in `contract/src`, SH5-owned) instead of masking it.
- [ ] **Step 6: Gates** → pass. **Commit** `feat(server): hls transcode streams and orphan stream cleanup (TranscodePort)`

### Task MT5: Shutdown slot and area close

**Files:**
- Modify: `media-tools-service.ts` (`stop`), `server/src/ports/real.ts` (`mediaTools` slot), `server/test/media-tools/media-tools-service.test.ts`, `server/porting/media-tools.md`

- [ ] **Step 1: Write the failing test** `mediaTools slot stops encodes, embeds and streams` in `media-tools-service.test.ts`: with the hanging fake runner (MT2) holding one encode, one embed and one transcode, the slot's `stop()` resolves within 2 s, all three abort signals fired, every stream's interval and reset timeout cleared, no event recorded after `stop()` began.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `MediaToolsService.stop()` (`AbMerge.stop`, `AudioMetadata.stop`) and the `real.ts` slot `mediaTools: { start: idleService.start, stop: () => Promise.all([mediaTools.stop(), transcode.stop()]).then(() => {}) }`.
- [ ] **Step 4: Run** `cd server && bun test` → PASS; `cd server && bun test test/background.test.ts` → PASS.
- [ ] **Step 5: SIGTERM check.** Start the server on a contract fixture copy (`bun server/src/index.ts` with the copy's `CONFIG_PATH`, `METADATA_PATH`), start an encode of Book Solo with `FFMPEG_PATH` = `contract/fixtures/bin/slow-ffmpeg.sh`, open a transcode session, `kill -TERM <pid>` → exit 0 within 10 s, `pgrep -f ffmpeg` → none from this run; restart → the old stream dir is gone (`removeOrphanStreams`). Record the output in the task report.
- [ ] **Step 6: Porting row** "Shutdown kills running ffmpeg children" (legacy's `process.exit` leaves them running as orphans; Global Constraints require no orphan process). Check every row in `server/porting/media-tools.md` has its test or case named.
- [ ] **Step 7: Gates** → pass; `scripts/check-no-macos.sh` → clean; `grep -rn "CARRY Plan 3" server/src/routes/api/admin.ts` → only the backup line (BN's). Push; `gh run list --branch modernize/p3-media-tools --limit 1` → `success`. **Commit** `feat(server): media tools shutdown and area close`

---

## Self-review

- **Coverage:** `TranscodePort` (MT4), `MediaToolsPort` all seven members (MT1 `ffprobe`, `metadataObject`; MT2 encode trio; MT3 embed pair + `queuedEmbedMetadata` via SH1's hook), `streams` and `mediaTools` slots (MT4, MT5), security carry (MT2), every MT row of the index's pending table: `pending/plan3/playback.ts` (MT4, all seven), the two `items:` cases (MT1), the four `tools:` cases (MT2 two, one converted to a socket case with the reason recorded; MT3 two). Legacy-owned files each map to a task: `ffmpegHelpers` (MT1, MT2, MT4), `TrackProgressMonitor` (MT1), `AbMergeManager` (MT2), `AudioMetadataManager` (MT3), `Stream`, `hlsPlaylistGenerator`, `removeOrphanStreams` (MT4).
- **Parity proof per the index:** argument lists compared with legacy's `_getArguments()` (MT1, MT2, MT4), real ffmpeg runs on tiny fixtures in `bun test` (CI has ffmpeg, SH3), socket cases for every event family MT emits (`task_*`/`track_*` MT2, `metadata_embed_queue_update` MT3, `stream_open`/`stream_closed` MT4). `stream_progress`, `track_progress` and `task_progress` are timing-dependent: unit-tested, not recorded.
- **Type consistency:** `EncodeOptions`, `ConcatTrack`, `EmbedInput`, `FFMetadataObject` defined once (Interfaces) and used by MT2–MT4; `checkSegmentNumberRequest` answers `number | null` as `StreamHandle` (Plan 2) declares.
- **Known risks:** the cancel case's legacy payload (MT2 stop rule); `hls: live stream segment` timing (MT4 Step 5).
