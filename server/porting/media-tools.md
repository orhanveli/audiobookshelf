# Deviations: media tools (m4b encode, metadata embed, HLS transcode)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 area MT (`media-tools/**`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Embed progress percent | fluent-ffmpeg's `progress.percent`: the progress time over the duration fluent parses from ffmpeg's stderr (`Duration:` of the input) | `embedFile` divides the progress seconds by the audio file's known duration (`durationSeconds`) | fluent-ffmpeg is not ported. Same value for a `-c copy` embed (the input duration is the file's duration); no client reads the percent beyond the progress bar (`task_progress`, `track_progress`). |
