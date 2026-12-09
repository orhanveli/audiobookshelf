# Deviations: collections and feeds (A5)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly; a contract diff that is not covered by a row is a bug. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 2 A5 (and S7's playlist core).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| Playlists (S7 `removeMediaItemsFromPlaylists`, `getPlaylistExpanded`) | A playlist entry whose book, episode, podcast or library item row is gone makes `toOldJSONExpanded` throw a `TypeError` (`Playlist.js:356-366`, `mediaItem` is null), so the request answers the 500 page. | The entry is left out of the expanded JSON. | A dangling entry cannot arise through the API (deleting an item removes its entries); a 500 on a damaged row helps nobody. |
