# Deviations: realtime (Socket.IO)

Each row: what legacy does, what this server does, why. Anything not listed here or in the other `server/porting/*.md` files is meant to match legacy exactly. Format and rules: `server/PORTING.md` (Recipe step 8).

Plan 3 shared tasks (SH2: `realtime/socket-service.ts`, `realtime/cover-search.ts`).

| Area | Legacy | Here | Why |
| --- | --- | --- | --- |
| `message_all_users` without a payload (security fix: availability) | An admin socket that sends the event with no argument makes `payload.message` throw inside the listener; the uncaught exception ends the process (`SocketAuthority.js:243-252`, `Server.js:243-245`). | Nothing is emitted and the server keeps running. With a payload it matches legacy (`admin_message` with `payload.message || ''`). | Security (availability / DoS) fix under Plan 2 owner decision 2: one socket message must not end the process. Pinned by `test/realtime/socket-service.test.ts` (`message_all_users from an admin …`); SH5's socket contract suite can add a case. |
| Socket.IO client bundle | Each `Server` attached to the HTTP server serves `socket.io.js`, `socket.io.min.js`, `socket.io.esm.min.js` and their maps under its path (`serveClient` default). | Not served: those paths reach the engine, which answers 400 `Transport unknown` like any other unknown request under the mount. | The web client and the mobile apps bundle `socket.io-client`; `@socket.io/bun-engine` has no client serving. |
