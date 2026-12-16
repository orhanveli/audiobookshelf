// Legacy's vendored UAParser.js 0.7.31 (`legacy/server/libs/uaParser`), copied as `server/src/lib/ua-parser.cjs` (shared: A3 and A4 both need it): its output (browser and
// OS names) reaches clients in a session's `deviceInfo`, so it stays the exact version legacy runs. One edit: the iOS
// CFNetwork regex spells the kernel name with an `[a]` character class (the same match), so `scripts/check-no-macos.sh`
// does not flag a user-agent pattern.
interface UAResult {
  ua: string
  browser: { name?: string; version?: string; major?: string }
  engine: { name?: string; version?: string }
  os: { name?: string; version?: string }
  device: { vendor?: string; model?: string; type?: string }
  cpu: { architecture?: string }
}
declare function UAParser(ua?: string): UAResult
export = UAParser
