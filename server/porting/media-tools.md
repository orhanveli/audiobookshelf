# Deviations: media tools (m4b encode, metadata embed, HLS transcode)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 area MT (`media-tools/**`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Embed progress percent | fluent-ffmpeg runs ffprobe on the audio file in parallel with ffmpeg and divides the progress time by the probed `format.duration`; until that probe has answered, a progress event has no percent and nothing is emitted | `embedFile` divides the progress seconds by the audio file's stored duration (`durationSeconds`), so the first progress events have a percent too; a stored duration of 0 reports no percent | fluent-ffmpeg is not ported, and the duration is already known from the scan. Same value for a `-c copy` embed; no client reads the percent beyond the progress bar (`task_progress`, `track_progress`). |
| ffmpeg killed from outside (Docker OOM killer) | Any SIGKILL counts as a user cancel (`err.message.includes('SIGKILL')` gives `FFMPEG_CANCELED`): `AbMergeManager` logs `Task cancelled` and returns, so the m4b encode task never fails or finishes | Only a kill sent by the `FfmpegRunner` (abort, shutdown) is `FFMPEG_CANCELED`; any other signal is a failure with fluent's text `ffmpeg was killed with signal <signal>` | A task killed for lack of memory must end as failed, not stay running in the client for ever. |
