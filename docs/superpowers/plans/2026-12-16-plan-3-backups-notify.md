# Plan 3 · Area BN: Backups, notifications, email

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `BackupPort`, `NotificationPort` and `EmailPort` become real services, so the Bun server creates, lists, uploads, downloads, applies and schedules backups, fires Apprise notifications and sends mail as legacy 2.38 does, with backups restorable across both servers.

**Architecture:** Three classes in `server/src/backups-notify/`, built in `ports/real.ts` from the SH1 `PortContext` and reached by other areas only through `deps.ports`. Backups keep legacy's zip format (`details`, `absdatabase.sqlite`, `metadata-items/`, `metadata-authors/`) with legacy's own libraries (`archiver` for writing; for reading, the scanner's vendored `node-stream-zip`, `server/src/lib/node-stream-zip.cjs`, P3-R17); the DB snapshot is `VACUUM INTO` in a worker thread (P3-R10); a restore copies the backup's rows into the open connection and resets every in-memory holder of DB-derived state (P3-R9), so no service has to swap its DB handle. Notifications post to Apprise with `fetch`; email goes through `nodemailer`.

**Tech Stack:** Bun 1.4.5, TypeScript strict, `bun:sqlite`, `bun test`, `contract/` harness. Pins this area adds (one `shared: deps` commit each, BN2 and BN3): `nodemailer` (legacy resolves `6.9.13`; P3-R13, BN2 step 1), `archiver` (legacy vendors it in `legacy/server/libs/archiver`; registry on 2026-12-16: `archiver@8.0.0`). No `node-stream-zip` pin: SC1.2's vendored copy is the zip reader (P3-R17). The cron scheduler and the start-up cleanup come from WC1 (`lib/cron.ts`, `db/startup-cleanup.ts`).

**Spec:** `docs/superpowers/specs/2026-12-07-stack-modernization-design.md` §5.1 (Backups bullet, version gate 2.35.0), §5.2 Background work, §5.6 Rollback check (b), §8.2, §8.8. Index: `docs/superpowers/plans/2026-12-16-plan-3-realtime-background.md` (Global Constraints and Review Focus apply here unchanged; BN row and "BN:" carry bullet). Shared Interfaces: `2026-12-16-plan-3-shared.md` (SH1 `PortContext`, `NotificationPort` additions, `BackupPort.updateCronSchedule`; SH4 `BackgroundServices.backups` / `.notifications`, `createPorts`).

**Legacy owned:** `managers/BackupManager.js` (505 lines), `objects/Backup.js` (80), `managers/NotificationManager.js` (236), `managers/EmailManager.js` (72). Read-only helpers: `objects/Notification.js` (`replaceVariablesInTemplate`, `getApprisePayload`, `updateNotificationFired`), `objects/settings/NotificationSettings.js` (`isUseable`, `getActiveNotificationsForEvent`), `objects/settings/EmailSettings.js:114-138` (`getTransportObject`), `Database.js:176-205` (what `reconnect` redoes).

**Branch:** `modernize/p3-backups-notify`, one worker, BN1–BN6 in order. Starts after SH merges. Three waits, each ended by `git merge feat/modernize-stack` once the coordinator has cherry-picked the commit (never rebase): BN3 needs SC1.2's `shared: vendor node-stream-zip`; BN5 needs WC1's `shared: start-up DB cleanup`; BN6 needs WC1's `shared: cron scheduler`. If BN reaches one before it lands, report and wait. BN5's two `shared:` commits (`FilterDataCache.clear`, `ShareRegistry.reload`, P3-R20) are pushed one by one for the coordinator to cherry-pick; nobody waits for them. BN merges after WC (P3-R20: BN5's cron reset calls `CronPort.reload`, which WC4 implements; until WC merges the call reaches SH1's no-op).

## Global Constraints

The index's Global Constraints, plus:

- Backup format unchanged: zip entries `absdatabase.sqlite`, `metadata-items/…`, `metadata-authors/…`, `details` (four lines: id, key `sqlite`, `createdAt` ms, server version `2.39.0`), file `<id>.audiobookshelf`, id `YYYY-MM-DD[T]HHmm` in server local time, zlib level 9.
- A restore refuses a DB whose `migrationsMeta.version` is older than 2.35.0 or newer than 2.39.0, with `assertSchemaVersion`'s message (`server/src/db/schema-version.ts`); after a restore the DB is stamped with `stampVersion` like a start.
- The Apprise URL is posted to without the SSRF guard (Plan 2 owner decision 1); the call site carries a one-line comment pointing at `services/admin/notifications.ts:122`.
- No real mail, no real network in tests: a fake SMTP server (`server/test/helpers/fake-smtp.ts`) and the contract stub server (`contract/stubs/backups-notify.ts`, keys under `/backups-notify/`).

## Review Focus

The index lists the restore line (legacy 2.38 backup on new, new backup on legacy 2.38, pre-2.35 refused, traversal on upload). Area-specific additions, each pinned below:

- **Backup scheduled at the same minute as a manual one** (same id). Expected: the zip is overwritten and the list holds one entry, as legacy (`splice`). Pinned in BN3 `create twice in one minute keeps one entry`.
- **Notification storm** (many episodes downloaded at once). Expected: one send at a time, `notificationDelay` between, queue capped at `maxNotificationQueue` with legacy's warn line, overflow dropped. Pinned in BN1 `queue caps at maxNotificationQueue`.
- **Apprise endpoint hangs.** Expected: the post gives up after 6000 ms and counts as a failure (`numConsecutiveFailedAttempts + 1`, disabled at `maxFailedAttempts`). Pinned in BN1 `send times out after 6 s` (fake timers or a 6 s budget with an injected timeout).
- **Restore while users browse.** Expected: the copy runs in one synchronous `immediate` transaction, so no request sees a half-restored DB; afterwards every in-memory holder of DB-derived state is reset (BN5 Step 5 table: settings, start-up cleanup, OIDC config, item cache, backup schedule, watcher, filter data, shares, crons), while open playback sessions and the token secret are kept as legacy keeps them (P3-R20, P3-R22). Pinned in BN5's per-row apply tests.
- **Backup folder holds a stray or malicious `.audiobookshelf` file** (truncated zip, no `details`, `details` over 1 MiB, an entry named `metadata-items/../../x`). Expected: skipped at load with legacy's error line, never listed, never extracted. Pinned in BN3 `load skips bad files` and BN4 `upload rejects a malicious entry`.

## Rulings (proposed here, recorded in the index: BN-R1 = P3-R9 with three conditions, BN-R2 = P3-R10, BN-R3 = P3-R11, moved into SH5)

- **BN-R1 (restore without reconnect):** legacy closes Sequelize, swaps `absdatabase.sqlite` and reconnects. Every new service holds the `db` handle from `buildDeps`, so BN copies instead: `ATTACH` the extracted DB, then in one immediate transaction delete every live table's rows and insert the backup's rows by column name (`libraryItems` cleared first and filled last, so the `bookAuthors` insert/delete triggers touch no row), then `stampVersion`, `ANALYZE`. Same data as legacy's swap; the live DDL is kept (identical for every DB ≥ 2.35.0, which the version gate guarantees). — Reason: no change to `composition.ts` or any service. — Cost if wrong: a reconnect seam in SH-owned files later; the cross-restore test catches any data difference. Accepted as P3-R9 with three conditions (every table incl. `sqlite_sequence` and `migrationsMeta`, integrity and foreign-key checks before COMMIT; every in-memory holder reset; full-dump comparison): BN5's Produces block and Step 5 table state them.
- **BN-R2 (DB snapshot):** legacy uses node-sqlite3's online backup API; `bun:sqlite` has none, so the snapshot is `VACUUM INTO '<config>/absdatabase.<id>.sqlite'` run in a `Worker` on a read-only connection (keeps HTTP responsive, as legacy's thread-pool backup did), with legacy's 2-minute limit and `'Backup timed out'`. — Cost if wrong: file is valid SQLite but not page-identical (no consumer compares pages).
- **BN-R3 (multipart binary content):** the traversal case needs real zip bytes; contract multipart file `content` is UTF-8 only. SH5 adds `contentBase64?: string` to `ContractRequest.multipart.files[]` (P3-R11); BN4 only uses it. — Cost if wrong: none (additive).

---

### Task BN1: Notification service (`NotificationPort`)

> **Plan note (after execution, 2026-12-16):** legacy won over this task's text twice. (1) The settings are read again after a send, so an admin edit made during the send survives, as with legacy's shared settings object. (2) The contract cases mask `lastFiredAt` with `dbMasks`, not with `allow`.

**Files:**
- Create: `server/src/backups-notify/notification-service.ts`, `server/test/backups-notify/notification-service.test.ts`, `contract/stubs/backups-notify.ts`, `contract/cases/p3-backups-notify-notifications.ts`, `contract/sockets/backups-notify.ts`, `server/porting/backups-notify.md`
- Modify: `server/src/ports/real.ts` (`notifications` port line, `notifications` slot line), `contract/cases/pending/plan3/admin.ts` (remove the three `notifications: …` cases)

**Interfaces:**
- Consumes: `PortContext` (SH1); `SettingsService.getNotificationSettings()` / `saveNotificationSettings(v)` (exist); `notificationData` (`services/admin/notifications.ts`); `ctx.ports().realtime.adminEmitter`; `deps().libraries` for the library name; `BackgroundService` (SH4).
- Produces:
  ```ts
  export class NotificationService implements NotificationPort, BackgroundService {
    constructor(ctx: PortContext, opts?: { sendTimeoutMs?: number }) // default 6000 (axios timeout)
    // NotificationPort: fireTestEvent, sendTestNotification, onPodcastEpisodeDownloaded, onBackupCompleted, onBackupFailed, onRSSFeedFailed, onRSSFeedDisabled
    /** Legacy `triggerNotification(eventName, eventData, intentionallyFail)` with the queue (`:151-210`). */
    triggerNotification(eventName: string, eventData?: Record<string, unknown>, intentionallyFail?: boolean): Promise<void>
    start(): Promise<void>   // resolves at once
    stop(): Promise<void>    // clears the notificationDelay timer, drops the queue
  }
  /** `Notification.replaceVariablesInTemplate` (`objects/Notification.js:104-115`): only truthy values replace, first occurrence per match. */
  export function replaceVariablesInTemplate(template: string, data: Record<string, unknown>): string
  ```
  PD calls `onPodcastEpisodeDownloaded`/`onRSSFeed*` and BN3 calls `onBackup*` through `ctx.ports().notifications`.

- [ ] **Step 1: Write the failing tests** in `notification-service.test.ts`, a `Bun.serve` on port 0 as the Apprise sink, `recordingPorts()` for `realtime`, real `SettingsService` on a temp DB copy:
  - `no Apprise URL: triggerNotification returns, nothing posted, nothing emitted`
  - `posts { urls, title, body } as JSON with templates filled`: notification `{ eventName: 'onTest', titleTemplate: 'Hi {{version}}', bodyTemplate: '{{ missing }} x', urls: ['json://a'] }`, `fireTestEvent(false)` → sink got `{"urls":["json://a"],"title":"Hi v2.39.0","body":"{{ missing }} x"}`, `content-type: application/json`
  - `success updates counters and emits notifications_updated`: stored row has `numTimesFired: 1`, `lastAttemptFailed: false`, `numConsecutiveFailedAttempts: 0`, `lastFiredAt` set; `calls` has `{ port: 'realtime', method: 'adminEmitter', args: ['notifications_updated', <settings JSON>] }`
  - `fail=1 counts a failure without posting`; `disabled after maxFailedAttempts` (5 failures → `enabled: false`, legacy's `reached max failed attempts` error line)
  - `queue caps at maxNotificationQueue`: with `maxNotificationQueue: 2`, four triggers while one sends → two queued, one warn `Notification queue is full - ignoring event onTest`, sends happen in order with `notificationDelay` between
  - `send times out after 6 s`: sink never answers, `sendTimeoutMs: 50` → failure counted
  - `sendTestNotification uses the event's testData`; `unknown event → false` with legacy's error line
  - `onBackupCompleted event data`: `{ completionTime, backupPath, backupSize, backupCount: 3, removedOldest: 'false' }` for `removedOldest = false`; `onPodcastEpisodeDownloaded` data keys in legacy's order (`:32-45`), `libraryName: 'Unknown'` for a missing library
  - `stop clears the pending delay timer` (no send after `stop()`)
- [ ] **Step 2: Run** `cd server && bun test test/backups-notify/notification-service.test.ts` → FAIL (module not found).
- [ ] **Step 3: Implement** `NotificationService`. The queue state (`sendingNotification`, `notificationQueue`) is per instance. Settings are read with `getNotificationSettings()` at the start of `triggerNotification`, the same object mutated and saved with `saveNotificationSettings`, then emitted, as legacy mutates `Database.notificationSettings`. The send is `fetch(appriseApiUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(sendTimeoutMs) })`, success = `res.ok`; log lines as legacy (`sendNotification: <event>/<id> response=` debug, `error=` error). Comment at the fetch: Apprise URL deliberately unguarded (Plan 2 owner decision 1). In `ports/real.ts` replace the `notifications` port line and the `notifications` slot with one `NotificationService`.
- [ ] **Step 4: Run** the unit test → PASS.
- [ ] **Step 5: Contract cases.** `contract/stubs/backups-notify.ts`: `POST /backups-notify/apprise` → 200 `{}`; `POST /backups-notify/apprise-fail` → 500. Move the three pending `notifications: …` cases into `p3-backups-notify-notifications.ts`, the Apprise setup URL becoming `{{stubOrigin}}/backups-notify/apprise`, `mutates: true` on every case whose setup PATCHes settings; add `notifications: test send, Apprise answers 500` (setup URL `…/apprise-fail`, legacy 500) and `notifications: fire test event with Apprise URL` (`dbTables: ['settings']`, `allow` on the `lastFiredAt` pointer with a reason comment). `contract/sockets/backups-notify.ts`: `sockets: notifications_updated after a test event` (admin client; `http` PATCH Apprise URL, `http` GET `/api/notifications/test`; `waitFor: 'notifications_updated'`; a `user` client records nothing).
- [ ] **Step 6: Run** `bun contract/src/run.ts --case notifications:` and `--case 'sockets: notifications'` → all match. Start `server/porting/backups-notify.md` (header as the other area files) with a row "Apprise post uses `fetch` (axios in legacy): same JSON body, 6 s timeout, redirects followed".
- [ ] **Step 7: Gates and commit.** `cd server && bun test`, `bunx tsc --noEmit -p server`, `-p contract` → clean. `git commit -m "feat(notifications): notification service on Apprise with legacy queue"`

### Task BN2: Email service (`EmailPort`)

**Files:**
- Create: `server/src/backups-notify/email-service.ts`, `server/test/backups-notify/email-service.test.ts`, `server/test/helpers/fake-smtp.ts`, `contract/cases/p3-backups-notify-emails.ts`
- Modify: `server/package.json`, root `bun.lock` (standalone `shared: deps` commit), `server/src/ports/real.ts` (`email` port line), `contract/cases/pending/plan3/admin.ts` (remove the two `emails: …` cases)

**Interfaces:**
- Consumes: `SettingsService.getEmailSettings()` (exists), `EreaderDevice` (`db/json-types.ts`).
- Produces:
  ```ts
  export class EmailService implements EmailPort {
    constructor(ctx: PortContext)
    sendTest(): Promise<PortResult>
    sendEBookToDevice(ebookPath: string, device: EreaderDevice): Promise<PortResult>
  }
  /** `EmailSettings.getTransportObject()` (`EmailSettings.js:114-138`), keys in that order. */
  export function transportOptions(s: EmailSettings): { host: string | null; secure: boolean; port?: number; auth?: { user: string; pass: string | null }; tls?: { rejectUnauthorized: false } }
  ```
- Produces (`test/helpers/fake-smtp.ts`): `startFakeSmtp(opts?: { failData?: boolean }): Promise<{ port: number; messages: { from: string; to: string[]; data: string }[]; stop(): Promise<void> }>` — `Bun.listen` on 127.0.0.1:0, plain SMTP (220 greeting, `EHLO` → 250 without STARTTLS, `AUTH PLAIN`/`LOGIN` → 235, `MAIL`/`RCPT` → 250, `DATA` → 354 then 250 or 554 when `failData`, `QUIT` → 221).

- [ ] **Step 1: Pin nodemailer.** `bun info nodemailer@6.9.13` and check the GitHub advisories for `nodemailer` (`bun audit` after adding it). If 6.9.13 has an open advisory, pin the lowest fixed version whose `createTransport`/`verify`/`sendMail` API is unchanged and record it as a Plan 3 ruling (security fix, not a swap); else pin `6.9.13`. Add `@types/nodemailer` (dev) at the matching major. Commit `shared: deps nodemailer` (package.json + bun.lock only).
- [ ] **Step 2: Write the failing tests:**
  - `transportOptions`: port 587 with `secure: true` → `secure: false`; port 465 keeps `secure: true`; `user` set and `pass: null` → `auth: { user, pass: null }`; `rejectUnauthorized: false` → `tls: { rejectUnauthorized: false }`; port 0/null → no `port` key
  - `sendTest sends to testAddress, else fromAddress`: fake SMTP gets subject `Test email from Audiobookshelf`, body `Success!` → `{ ok: true }`
  - `verify fails → 400 'Failed to verify SMTP connection configuration'` (port with nothing listening)
  - `send fails → 400 with the error message` (`failData: true`)
  - `sendEBookToDevice attaches the file by path`: `to` is `device.email`, subject `Here is your Ebook!`, html `<div dir="auto"></div>`, attachment filename = basename of the path, content = file bytes
- [ ] **Step 3: Run** `cd server && bun test test/backups-notify/email-service.test.ts` → FAIL.
- [ ] **Step 4: Implement** `EmailService`: a new transporter per call (legacy builds one per call from current settings), `verify()` then `sendMail()`, log lines as legacy (`[EmailManager] Sending test email`, `Sending ebook "<file>" to device "<name>"/"<email>"`, the success and failure lines). Replace the `email` port line in `ports/real.ts`.
- [ ] **Step 5: Run** the unit test → PASS. If nodemailer fails under Bun (a test fails inside nodemailer, not in our code), stop and report: a swap is an owner-visible ruling.
- [ ] **Step 6: Contract.** Move both `emails: …` cases into `p3-backups-notify-emails.ts` unchanged (no SMTP host → both servers answer the verify 400). `bun contract/src/run.ts --case emails:` → match. The success path stays unit-only (the stub server is HTTP only); row in `server/porting/backups-notify.md`: "email success path proven against a fake SMTP server, not in the contract suite".
- [ ] **Step 7: Gates, commit** `feat(email): email service on nodemailer`

### Task BN3: Backup model, load, list, create, remove, path change, start

**Files:**
- Create: `server/src/backups-notify/backup.ts`, `server/src/backups-notify/backup-service.ts`, `server/src/backups-notify/db-snapshot.ts`, `server/src/backups-notify/db-snapshot-worker.ts`, `server/test/backups-notify/backup.test.ts`, `server/test/backups-notify/backup-service.test.ts`, `server/test/helpers/backup-zip.ts`, `contract/cases/p3-backups-notify-backups.ts`
- Modify: `server/package.json`, root `bun.lock` (`shared: deps archiver`), `server/src/ports/real.ts` (`backups` port line, `backups` slot line), `contract/cases/pending/plan3/admin.ts` (remove `backups: create`, `download`, `delete`, `path change`)

**Interfaces:**
- Consumes: `PortContext`; `StreamZip` from `server/src/lib/node-stream-zip.cjs` (SC1.2: `StreamZip.async({ file })`, `entries()`, `entryData(name)`, `extract(entry, outPath)`, `close()`); `ctx.settings.serverSettings.backupPath | backupsToKeep | maxBackupSize | backupSchedule`; `ctx.config.backupPathOverride | configPath | metadataPath | dbPath`; `ctx.ports().notifications.onBackupCompleted | onBackupFailed` (BN1); `SERVER_VERSION` (`server/src/version.ts`).
- Produces (`backup.ts`):
  ```ts
  /** Legacy `objects/Backup.js`; `toJSON` keys in legacy's order. */
  export interface BackupJSON { id: string; key: string | null; backupDirPath: string; datePretty: string; fullPath: string; path: string; filename: string; fileSize: number | null; createdAt: number; serverVersion: string | null }
  export function backupFromDetails(details: string[], fullPath: string): BackupJSON   // `construct`: key '1' → null, createdAt Number(), version || null
  export function newBackup(backupDirPath: string, now?: Date): BackupJSON            // `setData`: id 'YYYY-MM-DDTHHmm', key 'sqlite', serverVersion SERVER_VERSION
  export function detailsString(b: BackupJSON): string                                // id, key, createdAt, serverVersion joined by '\n'
  ```
  (`services/admin/backups.ts` keeps its narrower `BackupJSON`; it reads `list()` as before.)
- Produces (`db-snapshot.ts`): `snapshotDb(dbPath: string, outPath: string, timeoutMs?: number /* 120_000 */): Promise<string>` — resolves `outPath`; rejects `'Backup timed out'` (worker terminated) or the SQLite error message.
- Produces (`backup-service.ts`):
  ```ts
  export class BackupService implements BackupPort, BackgroundService {
    /** `now` for the backup id and dates (tests pin the minute). BN6 adds `schedule?: typeof schedule` (WC1's `lib/cron.ts`, P3-R14). */
    constructor(ctx: PortContext, opts?: { now?: () => Date })
    // BackupPort: list, backupPath, backupPathEnvSet, create, remove, filePath, updatePath, updateCronSchedule; upload (BN4), apply (BN5)
    /** Legacy `init()`: ensure the folder (failure throws `[BackupManager] Failed to ensure backup directory at "<path>"`), loadBackups, scheduleCron (BN6). */
    start(): Promise<void>
    stop(): Promise<void>     // stops the schedule (BN6); a running backup is left as legacy leaves it on exit
    /** Legacy `runBackup()`: true on success. Scheduled runs (BN6) call it. */
    runBackup(): Promise<boolean>
  }
  ```
- Produces (`test/helpers/backup-zip.ts`): `writeBackupZip(path: string, entries: Record<string, string | Uint8Array>): Promise<void>` (stored entries, any names, used by BN3–BN5 tests to build good and bad backups).

- [ ] **Step 1: Pin the zip writer.** Legacy vendors `archiver`; add `archiver@8.0.0` (re-check with `bun info`; `@types/archiver` dev). Commit `shared: deps archiver`. If it fails under Bun in step 5, the swap is a ruling with the failing test as evidence (candidate: the same API over `fflate`), never silent. Reading uses the vendored `lib/node-stream-zip.cjs` (merge `feat/modernize-stack` once SC1.2's commit is there).
- [ ] **Step 2: Write the failing tests.** `backup.test.ts`: `construct from details` (`['2026-01-02T0304', '1', '1767322000000', '2.38.0']` → `key: null`, `filename`, `path: 'backups/<file>'`, `backupDirPath`); `setData uses local time` (TZ pinned in the test: `process.env.TZ = 'UTC'` before import), `datePretty` `'Fri, Jan 2 2026 03:04'`; `detailsString` round-trips through `backupFromDetails`. `backup-service.test.ts` (temp config/metadata dirs, a copy of `server/test/fixtures` DB, recording ports):
  - `start creates the folder and loads backups` (two valid zips, one without `details`, one with a 2 MiB `details`, one truncated file) → `list()` holds the two, legacy's three error lines logged; `Old unsupported backup` warn for a pre-sqlite one (key null)
  - `start fails when the folder cannot be made` (backupPath under a file) → rejects with legacy's message
  - `create writes a legacy-shaped zip`: `create()` → `{ ok: true, value }`, zip entries `absdatabase.sqlite`, `metadata-items/…`, `metadata-authors/…`, `details` (read back with the vendored `node-stream-zip`), the extracted DB's full dump (every table, `SELECT * ORDER BY rowid`) equals the fixture DB's, no `absdatabase.*.sqlite` left in the config dir, `onBackupCompleted` recorded with `(backup, 1, false)`
  - `create twice in one minute keeps one entry` (`opts.now` fixed)
  - `backupsToKeep removes the oldest` (`backupsToKeep: 1`, a pre-existing older backup) → file gone, `onBackupCompleted(…, 1, true)`
  - `maxBackupSize aborts` (`maxBackupSize` tiny via settings, metadata with a 2 MB file) → `create()` → `{ ok: false, status: 500 }`, `onBackupFailed` recorded, partial file removed
  - `snapshot failure → onBackupFailed(message)` (dbPath pointing at a non-DB file)
  - `remove deletes file and entry`; `remove of an already deleted file still drops the entry` (fsExtra `remove` ignores ENOENT)
  - `filePath answers fullPath or null`; `backupPathEnvSet` mirrors `BACKUP_PATH`
  - `updatePath reloads from the new folder` (list then holds only that folder's backups)
- [ ] **Step 3: Run** `cd server && bun test test/backups-notify/` → the new tests FAIL.
- [ ] **Step 4: Implement.** `db-snapshot-worker.ts`: receives `{ dbPath, outPath }`, `new Database(dbPath, { readonly: true })`, `run('VACUUM INTO ?', [outPath])`, posts `{ ok: true }` or `{ ok: false, message }`. `snapshotDb` removes a leftover `outPath` first (`VACUUM INTO` refuses an existing file; legacy's backup API overwrites). `BackupService`: the folder and settings read at call time (`backupPath` getter = `ctx.settings.serverSettings.backupPath`), `runBackup` follows `BackupManager.js:333-391` step by step (ensure authors dir, snapshot to `<configPath>/absdatabase.<id>.sqlite`, `archiver('zip', { zlib: { level: 9 } })` to `fullPath` with the four entries in legacy's order, `progress` → `maxBackupSize * 1e9` abort + `removeBackup` after 500 ms, warnings/errors as legacy, temp DB removed, list update, keep count, `onBackupCompleted` not awaited). `create()` = `runBackup()` → `{ ok: true, value: list() }` or `{ ok: false, status: 500 }`. `upload`/`apply` reject `PortNotReadyError('backups', …)` until BN4/BN5. Replace the `backups` port line and slot in `ports/real.ts`.
- [ ] **Step 5: Run** the tests → PASS.
- [ ] **Step 6: Contract.** Move `backups: create as admin`, `download as admin`, `delete as admin`, `path change` into `p3-backups-notify-backups.ts`. Paths take the id from setup: `/api/backups/{{setup.0.backups.0.id}}/download` (P2-R43). `allow` (reason comment each): `id`, `datePretty`, `createdAt`, `fileSize`, `filename`, `fullPath`, `path` of every listed backup (the minute and size differ between runs); the download compares status and headers only (`content-disposition` filename masked: it carries the id). `bun contract/src/run.ts --case backups:` → the moved cases match.
- [ ] **Step 7: Gates, commit** `feat(backups): backup service create, list, remove, path change`

### Task BN4: Backup upload (security)

**Files:**
- Modify: `server/src/backups-notify/backup-service.ts`, `server/test/backups-notify/backup-service.test.ts`, `server/src/routes/api/admin.ts` (the `CARRY Plan 3` comment only, replaced by a pointer to `BackupService.upload`), `contract/cases/p3-backups-notify-backups.ts`, `contract/cases/pending/plan3/admin.ts` (remove the three `backups: upload …` cases), `contract/fixtures/backups/tiny.audiobookshelf` (new, binary, < 1 kB: `details` for `2020-01-01T0000`/`sqlite`/`1577836800000`/`2.38.0` and an empty `absdatabase.sqlite` entry)

**Interfaces:**
- Consumes: `sanitizeFilename` (`lib/upload-path.ts`), `UploadedFile.mv` (`lib/http-types.ts`), the vendored `StreamZip` (SC1.2), contract multipart `contentBase64` (SH5, P3-R11).
- Produces: `BackupService.upload(file: UploadedFile): Promise<PortResult<BackupJSON[]>>` — legacy `uploadBackup` (`BackupManager.js:103-181`) answers: extension not `.audiobookshelf` → 500 `Invalid backup file`; move failure → 500 `Failed to move backup file into backups directory`; unreadable zip (including a malicious entry name, which `node-stream-zip` rejects) → 400 `Failed to read backup file - backup might not be a valid .zip file`; no `absdatabase.sqlite` → 500 `Invalid backup with no absdatabase.sqlite file - might be a backup created on an old Audiobookshelf server.`; no `details` → 400 `Invalid backup file - missing details entry`; `details` over 1 MiB → 400 `Invalid backup file - details entry too large`; no server version → 500 `Invalid backup. Might be a backup created before version 2.0.0.`; every rejection removes the moved file.

- [ ] **Step 1: Write the failing tests:**
  - `upload name is sanitised into the backup folder`: name `../../x.audiobookshelf` → file at `<backupPath>/....x.audiobookshelf` (the exact name `sanitizeFilename` gives; assert equality with `join(backupPath, sanitizeFilename(name))` and that `dirname` is `backupPath`), nothing written two levels up
  - one test per rejection above, each asserting status, text, and that the file is gone
  - `upload rejects a malicious entry`: zip with `details`, `absdatabase.sqlite` and `metadata-items/../../escape.txt` → 400 text above, file removed, no `escape.txt` anywhere under the temp root
  - `same id replaces the listed backup` (warn line `Backup already exists with id … - overwriting`)
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `upload` per the Produces block; `node-stream-zip`'s `StreamZip.async`, `entries()`, `entryData('details')`, `close()` as legacy. The route's `CARRY Plan 3` comment becomes `// BackupService.upload sanitises the name (BackupManager.js:110).`
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Contract.** Move the three upload cases; the traversal case sends `contract/fixtures/backups/tiny.audiobookshelf` as `contentBase64` (read in the case file with `readFileSync(...).toString('base64')`), `allow` on `fileSize`/`datePretty` only (the id comes from `details`, so `fullPath` and `filename` are compared: they prove the sanitised location). `bun contract/src/run.ts --case 'backups: upload'` → match.
- [ ] **Step 6: Gates, commit** `fix(backups): sanitise uploaded backup names and validate zips (security)`

### Task BN5: Backup apply (P3-R9) and cross-restore

Starts after WC1's `shared: start-up DB cleanup` is on `feat/modernize-stack` (`git merge feat/modernize-stack` first).

**Files:**
- Create: `server/src/backups-notify/restore-db.ts`, `server/test/backups-notify/restore-db.test.ts`, `contract/test/p3-backups-cross-restore.test.ts`
- Modify (`shared:` commits, Step 1, P3-R20): `server/src/services/filter-data-cache.ts`, `server/test/services/filter-data-cache.test.ts`, `server/src/services/share-registry.ts`, `server/test/services/share-registry.test.ts`
- Modify: `server/src/backups-notify/backup-service.ts`, `server/test/backups-notify/backup-service.test.ts`, `contract/cases/p3-backups-notify-backups.ts`, `contract/sockets/backups-notify.ts`, `contract/cases/pending/plan3/admin.ts` (remove `backups: apply as admin`; the file keeps only MT's `tools: …` cases), `server/porting/backups-notify.md`

**Interfaces:**
- Consumes: `assertSchemaVersion`, `stampVersion`, `SchemaVersionError` (`db/schema-version.ts`); `SERVER_VERSION`; `ctx.deps().sqlite`; `runStartupCleanup(db)` (`db/startup-cleanup.ts`, WC1, P3-R5, P3-R21: the orphan steps included); `CronPort.reload()` (SH1, P3-R20; WC4 implements); the reset calls in the table of Step 5; `ctx.ports().realtime.emitter`; the vendored `StreamZip` (`extract`); SH5's `{{setup.<n>.<key>}}` in socket `http` steps (P3-R11).
- Produces (Step 1, two `shared:` commits on Plan 2 shared services, P3-R20):
  ```ts
  // services/filter-data-cache.ts
  /** Restore reset: drops every loaded library's filter data, so the next read reloads it from the DB. No legacy equivalent (legacy kept `Database.libraryFilterData` across a restore). */
  clear(): void
  // services/share-registry.ts
  /** Restore reset: clears every pending expiry timer, empties the open share list, then `init()` from the DB, so each share is held once (a bare `init()` would list every permanent share twice). `openSharePlaybackSessions` is kept (open sessions are kept, as legacy). No legacy equivalent (legacy's `ShareManager` kept its list until restart). */
  reload(): Promise<void>
  ```
- Produces (`restore-db.ts`):
  ```ts
  /**
   * P3-R9 (a). Synchronous (no await between ATTACH and DETACH, so no request interleaves). Opens `backupDbPath` read-only first and
   * runs `assertSchemaVersion` on it (throws SchemaVersionError). Then, outside any transaction (SQLite ignores both inside one):
   * `PRAGMA foreign_keys = OFF`, `ATTACH ? AS restore`. Records `PRAGMA restore.foreign_key_check` (the backup's own violations).
   * One `BEGIN IMMEDIATE` transaction over every table of live `main` (from `main.sqlite_master`, `type = 'table'`, every name
   * except `sqlite_stat%`, which `ANALYZE` rebuilds; `sqlite_sequence` and `migrationsMeta` included): delete its rows, insert the
   * backup's rows by the live table's column names (columns the backup lacks take their defaults; a table the backup lacks stays
   * empty); `libraryItems` cleared first and filled last (the `bookAuthors` triggers then touch no row); `sqlite_sequence` filled
   * after every other table, so the backup's counters win. Before COMMIT: `PRAGMA integrity_check` must answer `ok`, and
   * `PRAGMA main.foreign_key_check` must list exactly the backup's recorded violations (the copy adds none; a backup's own
   * violations are kept, as legacy's file swap keeps them); otherwise ROLLBACK and throw `Error('Restore check failed: <detail>')`.
   * Then `stampVersion`, COMMIT, DETACH; `foreign_keys = ON` in `finally`; then `ANALYZE`.
   */
  export function restoreDbFrom(sqlite: Database, backupDbPath: string, serverVersion: string): void
  ```
- Produces: `BackupService.apply(id: string): Promise<PortResult>` — legacy `requestApplyBackup` (`BackupManager.js:200-267`): no `absdatabase.sqlite` → 500 `Invalid backup file. Does not include absdatabase.sqlite. This might be from an older Audiobookshelf server.`; extract to `<configPath>/absdatabase-temp.sqlite`, missing after extract → 500 `Failed to extract sqlite db from backup`; schema gate → 500 with the `SchemaVersionError` message (new behaviour, spec §5.1; porting row); a failed restore check → 500 with its message, live DB untouched (rolled back); restore; temp file removed; `metadata-items/` and `metadata-authors/` extracted into `<metadataPath>/items` and `/authors` (dirs ensured first); then every reset of Step 5's table, in its order; `{ ok: true }`; then `realtime.emitter('backup_applied', undefined)` after the answer is decided (legacy emits after `sendStatus(200)`).

- [ ] **Step 1: Shared resets (P3-R20), two standalone commits**, each test-first (`bun test` the file → FAIL, implement, → PASS, `bunx tsc --noEmit -p server` → clean), pushed one by one:
  - `server/test/services/filter-data-cache.test.ts`: `clear drops every loaded library`: `set` two libraries → `clear()` → `get` answers `undefined` for both; `checkAuthorExists` still answers from the DB. Implement `clear()` (`this.data.clear()`). Commit `shared: FilterDataCache.clear for backup restore (P3-R20)`.
  - `server/test/services/share-registry.test.ts`, on a fixture copy with one permanent and one expiring share: `reload holds each share once` (after `init()` then `reload()`, the private list read through a cast holds two entries, not three; `Loaded permanent media item share` logged once per call); `reload clears the old expiry timers` (the expiring share's first `LongTimeout` is cleared: spy on `LongTimeout.prototype.clear`, or advance time past the expiry and see one `share_closed` emit, not two); `reload follows the DB` (a share row deleted before `reload()` is no longer found by `findBySlug`; a row inserted is found); `reload keeps open share playback sessions` (`findPlaybackSessionBySessionId` answers the same session). Implement `reload()` per the Produces block (reuses `close()` for the timers). Commit `shared: ShareRegistry.reload for backup restore (P3-R20)`.
  Tell the coordinator both hashes.
- [ ] **Step 2: Write the failing restore tests** in `restore-db.test.ts` (two temp copies of the fixture DB, A live, B the backup with changes). Every equality here is a full dump: for every table, `SELECT * FROM "<t>" ORDER BY rowid` as JSON (P3-R9 (c)), never a row count.
  - `every table equals the backup's`: B has an extra user, a deleted library item, a changed setting, an extra `mediaProgresses` row → after restore every table of A dumps equal to B's, except `migrationsMeta` (= B's rows with the version stamped `2.39.0`).
  - `sqlite_sequence and migrationsMeta are copied`: a test-only `CREATE TABLE seqtest (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)` in both A and B with different counters → A's `sqlite_sequence` equals B's after restore; B's extra `migrationsMeta` row is present.
  - `column order does not matter`: B's `users` rebuilt with its columns in another order → values land in the right columns.
  - `libraryItems author names come from the backup` (B's `libraryItems.authorNamesFirstLast` set to a sentinel → kept, proving the triggers did not rewrite it).
  - `the backup's own foreign key violations are kept; the checks pass` (B with one `bookAuthors` row whose `authorId` has no author → restored as is, no throw).
  - `a failing copy rolls back` (B lacks a column that is `NOT NULL` without default in A, so an insert fails → throws, A's dump unchanged, `PRAGMA foreign_keys` = 1, no `restore` schema attached).
  - `older than 2.35.0 refused, live DB untouched` (B's `migrationsMeta.version = '2.30.0'` → throws `SchemaVersionError` with the `older than the minimum supported 2.35.0` text; A's dump unchanged); `newer than the server refused`.
- [ ] **Step 3: Write the failing apply tests** in `backup-service.test.ts`: `apply restores, extracts metadata and emits backup_applied` (create, change a setting and a cover file, apply → setting back, cover back, `calls` has the emit after the result); `apply of a zip without absdatabase.sqlite → 500 text`; `apply of a pre-2.35 backup → 500 with the SchemaVersionError text, DB dump untouched, temp file removed`; and one test per row of Step 5's table that has a reset call (named after the row), each showing the holder answers from the restored DB afterwards: log level from the backup; the OIDC service re-reads its settings (spy on `reset`); `purgeAll` ran (cache dir emptied); an expired `sessions` row, a 2-second `playbackSessions` row and an orphan `series` row (P3-R21) inside the backup are gone; the backup schedule was re-read (until BN6: the call is recorded); the recording watcher port saw `removeLibrary` for each library before the restore and `addLibrary` for each library after it; `ctx.filterData.get(<library id>)` is `undefined` after a `set` before the restore; a share present live but absent from the backup is no longer found by slug and a permanent share in both is held once; the recording cron port saw `reload()` once, after the start-up cleanup (WC4 tests what `reload` does). Two tests for the rows kept as legacy: `an open playback session survives the restore` (still in `playbackSessions.sessions`); `a token signed before the restore still verifies after it` (P3-R22): sign an access token with the live secret, apply a backup whose `settings` row carries another `tokenSecret` → the old token still verifies and a new token is still signed with the old secret (legacy keeps `TokenManager.TokenSecret` until restart).
- [ ] **Step 4: Run** → FAIL.
- [ ] **Step 5: Implement** `restoreDbFrom` and `apply` per the Produces blocks. Table list from `main.sqlite_master`, columns from `PRAGMA main.table_info("<name>")` and `PRAGMA restore.table_info("<name>")`, identifiers quoted with `"` and doubled quotes. After the restore, `apply` resets the in-memory holders of DB-derived state (P3-R9 (b)), in this order; legacy's own reload is shown for each (`Database.reconnect` → `init` → `loadData` / `cleanDatabase`; `requestApplyBackup`'s `apiCacheManager.reset()` and `CacheManager.purgeAll()`):

  | # | Holder in `server/src` | Legacy on apply | Reset call here |
  |---|---|---|---|
  | 1 | `SettingsService` (server, email, notification settings; logger level and sorting prefixes read from it on every call) | `loadData` re-reads settings | `await ctx.settings.load()` |
  | 2 | DB start-up cleanup | `cleanDatabase` runs again | `await runStartupCleanup(ctx.db)` (WC1: the six orphan steps, duplicates, sessions, API keys; P3-R5, P3-R21) and `await ctx.deps().areas.playback.playbackSessions.removeShortSessions()` (Plan 2's short-session step) |
  | 3 | `OidcService` client configuration (`deps().areas.usersAuth.oidc`) | kept (passport strategy built at start) | `ctx.deps().areas.usersAuth.oidc.reset()` |
  | 4 | Item cache files | `CacheManager.purgeAll()` | `await ctx.deps().areas.items.cache.purgeAll()` |
  | 5 | API response cache | `apiCacheManager.reset()` | none: the new server has no API cache (Plan 2 deviation, `routes/api/libraries.ts:36`) |
  | 6 | Backup schedule (this service) | kept | `this.updateCronSchedule()` (BN6; a no-op until then) |
  | 7 | Watcher (`ctx.ports().watcher`) | kept on the old folders | `ctx.libraries.getAllWithFolders()` read before the restore; after it, `watcher.removeLibrary(l)` for each of those, then `watcher.addLibrary(l)` for each restored library (existing port members; a disabled watcher ignores both) |
  | 8 | `FilterDataCache` (`ctx.filterData`) | kept (`Database.libraryFilterData` is never cleared) | `ctx.filterData.clear()` (Step 1, P3-R20) |
  | 9 | `ShareRegistry` open shares and expiry timers (`deps().shares`) | kept | `await ctx.deps().shares.reload()` (Step 1, P3-R20) |
  | 10 | Library scan and podcast crons (`ctx.ports().cron`) | kept on the old libraries and podcasts | `await ctx.ports().cron.reload()` (SH1 member, WC4 implements, P3-R20). Not parked and no wait: the call compiles and runs against SH1's no-op until WC merges, and the merge order puts WC before BN, so BN merges onto the real `CronService`; the unit test checks the recorded call, WC4's tests check what `reload` does |
  | 11 | Open playback sessions (`deps().areas.playback.playbackSessions.sessions`), open share playback sessions, open HLS streams, the podcast download queue, the notification queue; `TokenService` JWT secret | kept (in-memory, ended by their clients or their own completion; `TokenManager.TokenSecret` is set once at start) | kept as legacy (P3-R20, P3-R22: a token signed before the restore still verifies; the restored `tokenSecret` is used after the next restart, as legacy) |
  | 12 | `UserService`, `LibraryService`, `LibraryItemService`, `FeedCore`, `TaskService`, log sinks | no DB-derived cache | nothing |

- [ ] **Step 6: Run** → PASS.
- [ ] **Step 7: Contract.** Move `backups: apply as admin` (setup creates the backup; `dbTables` with every table the fixture has, `allow` for `migrationsMeta` if legacy and new stamp differently, with the reason); socket case `sockets: backup_applied reaches every client` (`mutates: true`; admin and user clients; case `setup` POST `/api/backups`; `http` step GET `/api/backups/{{setup.0.backups.0.id}}/apply` (SH5 fills `{{setup…}}` in socket steps); both clients `waitFor: 'backup_applied'`). `bun contract/src/run.ts --case backups:` and `--case 'sockets: backup_applied'` → match.
- [ ] **Step 8: Cross-restore test** `contract/test/p3-backups-cross-restore.test.ts`, `describe.skipIf(!legacyBuilt)` like `servers.test.ts`, one `startServers({ area: 'backups-cross' })`. Comparison = full table dumps (P3-R9 (c)): both DB files read with `bun:sqlite`, every table, every row (`SELECT * ORDER BY rowid`), compared as JSON; never counts.
  - `new backup restores on legacy 2.38`: `POST /api/backups` on next, download the file, upload it to legacy, apply on legacy → 200; then legacy's DB dump equals next's DB dump, except `migrationsMeta` (legacy re-stamps on reconnect: assert legacy's `version` row is legacy's own value) and the `settings` row fields legacy rewrites on load (listed in the test with the reason); `GET /api/libraries` on legacy answers the fixture libraries.
  - `legacy 2.38 backup restores on new`: the reverse, same comparison.
  It runs in CI's `test` job ("Contract harness tests", `cd contract && bun test`; `setup-contract` builds legacy, P3-R12). Check that job's log shows both tests ran (not skipped); only if they were skipped, edit `.github/workflows/modernize-ci.yml` in this task and name it in the report.
- [ ] **Step 9: Porting rows** in `server/porting/backups-notify.md`: P3-R9 (row copy, checks, resets); rows 3, 8, 9 and 10 of the table reset what legacy keeps stale until its next restart (OIDC config, filter data, shares, crons; P3-R20); P3-R10, the 2.35.0 gate on apply (legacy migrates old backups up; new refuses, spec §8.2), "a backup whose zip has a malicious entry name is skipped at load and rejected at upload, as legacy (node-stream-zip `validateName`)".
- [ ] **Step 10: Gates, commit** `feat(backups): apply backups by row copy, cross-restore with legacy`

### Task BN6: Backup schedule and background wiring

Starts after WC1's `shared: cron scheduler` is on `feat/modernize-stack` (`git merge feat/modernize-stack` first).

**Files:**
- Modify: `server/src/backups-notify/backup-service.ts`, `server/test/backups-notify/backup-service.test.ts`, `server/test/background.test.ts` only if SH4's order test needs the real `BackupService` (it should not)

**Interfaces:**
- Consumes: `schedule(expression: string, fn: () => unknown): CronTask` and `CronTask { start(): void; stop(): void }` from `server/src/lib/cron.ts` (WC1, P3-R14): it throws legacy's validation message for an invalid expression, which `scheduleCron` catches and logs as legacy's try/catch does. `CronPort.updateBackupCronSchedule` (WC4) calls `ctx.ports().backups.updateCronSchedule()`.
- Produces: `BackupService` constructor `opts` gains `schedule?: typeof schedule` (default: `lib/cron.ts`'s `schedule`; tests pass a fake with the same type); `BackupService.updateCronSchedule(): void` and the private `scheduleCron()` with legacy's three branches and log lines (`Auto Backups are disabled`, `Disabling backup schedule`, `Starting backup schedule <s>`, `Restarting backup schedule <s>`, `Failed to schedule backup cron <s>`); `start()` ends with `scheduleCron()`; `stop()` stops the task.

- [ ] **Step 1: Write the failing tests:** `schedule off when backupSchedule is false` (info line, no task); `start schedules runBackup` (scheduler fake records the expression `'30 1 * * *'` and calls the callback → one backup); `updateCronSchedule: off → on → changed → off` (log lines in that order, the previous task stopped each time); `invalid expression logs and does not throw`; `stop stops the task`; `reload (updatePath) reschedules`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** per legacy `BackupManager.js:75-101`, with `opts.schedule ?? schedule` and the `CronTask` it returns kept for `stop()`.
- [ ] **Step 4: Run** → PASS. Then `cd server && bun test test/background.test.ts` → PASS with `backups` and `notifications` slots real.
- [ ] **Step 5: Full gates.** `cd server && bun test`; `bunx tsc --noEmit -p server`, `-p contract`; `bun contract/src/run.ts` → all match; `scripts/check-no-macos.sh` → clean; `grep -n "notifications\|backups\|email" server/src/ports/real.ts` → no `noop` on those lines; `grep -n "notifications:\|emails:\|backups:" contract/cases/pending/plan3/admin.ts` → nothing.
- [ ] **Step 6: Commit** `feat(backups): backup cron schedule`, push `modernize/p3-backups-notify`, report: commits, rulings BN-R1..R3 (and the nodemailer pin decision), `shared:` commits to cherry-pick, whether the cross-restore test runs in CI.

---

## Self-review

- **Carry coverage (index "BN:" bullet):** upload name sanitising → BN4; zip entries never outside the target → BN4 (upload rejects, load skips) and the restore extracts only after `node-stream-zip` validated names (BN5); restorable both ways → BN5 step 7 (full dumps, P3-R9 (c)); P3-R9 (a) and (b) → BN5 Produces and Step 5; P3-R20 → BN5 Step 1 (two `shared:` commits) and table rows 8–11; P3-R22 → BN5 Step 3 token test; `backup_applied` → BN5; fake SMTP and HTTP sink → BN1, BN2; Apprise unguarded with comment → BN1 step 3; pending `notifications: …` (3) → BN1, `emails: …` (2) → BN2, `backups: …` (8) → BN3 (4), BN4 (3), BN5 (1). P3-R1 notification hooks → BN1; `updateCronSchedule` → BN6.
- **Spec:** backup format unchanged (Global Constraints, BN3 zip test); 2.35.0 gate on restore (BN5); new backups restore on legacy (BN5 step 6, reused by Plan 5's rollback check).
- **Types:** `BackupJSON` here is the full legacy shape; `services/admin/backups.ts` keeps its narrower one (structurally compatible). `PortResult`, `UploadedFile`, `EreaderDevice`, `NotificationSettings` are Plan 2's. Port method names match `server/src/ports.ts` and SH1.
- **Open edges, each with a stated rule:** the nodemailer pin (P3-R13); the CI check of the cross-restore test (P3-R12). BN5's reset table is settled by P3-R20 (filter data, shares, crons reset; open sessions kept), P3-R21 (orphan cleanups inside `runStartupCleanup`) and P3-R22 (token secret kept).
- **Proportion:** six tasks for ~900 legacy lines; code appears only as signatures.
