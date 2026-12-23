# Deviations: scanner

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 scanner area (SC1: `scanner/**` file level; SC2: library level and `ScanService`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Refused cbr entry (`scanner/comic-extractors.ts`) | An entry whose name cannot be used (`a/../../evil2.jpg`) or whose header name differs from the path unrar writes (`x/a/../b.jpg`) fails, but unrar has already written the file: it stays in `<metadata>/tmp` | The same | Legacy bug, ported as is. The file never leaves the temp dir; the start-up sweep only removes `tmp-*` files, so it is not cleaned |
| Concurrent cbr reads (`scanner/comic-extractors.ts`) | Every cbr is extracted into the one `<metadata>/tmp` under the entry's own name and read or moved after an `await`: two cbr files handled at the same time (two libraries scanning) that both hold `ComicInfo.xml` or `001.jpg` can take each other's file | The same | Legacy bug, ported as is (found by reading, not reproduced) |
| Library folder that is, or is reached through, a symlink (`scanner/file-utils.ts` `recurseFiles`) | The listing holds real paths, but relative paths are cut by replacing the configured path: nothing is cut, so `path` is the whole real path (and a dot folder anywhere above hides every file) | The same | Legacy bug, ported as is; pinned by an oracle test |
| Symlink to one of its own parent folders inside a library (`scanner/file-utils.ts` `recurseFiles`) | Every listing resolves to the same real folder, so the walk never ends | The same | Legacy bug, ported as is (found by reading, not reproduced) |
