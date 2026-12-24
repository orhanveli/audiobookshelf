// Preloaded into the new server: every exit is a failed one, as when a stop is cut off after 10 s.
const exit = process.exit
process.exit = () => exit(1)
