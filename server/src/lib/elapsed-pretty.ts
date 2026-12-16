/** Legacy `utils/index.js` `elapsedPretty`. */
export function elapsedPretty(seconds: number): string {
  if (seconds > 0 && seconds < 1) return `${Math.floor(seconds * 1000)} ms`
  if (seconds < 60) return `${Math.floor(seconds)} sec`
  let minutes = Math.floor(seconds / 60)
  if (minutes < 70) return `${minutes} min`
  let hours = Math.floor(minutes / 60)
  minutes -= hours * 60
  const days = Math.floor(hours / 24)
  hours -= days * 24
  const timeParts: string[] = []
  if (days) timeParts.push(`${days} d`)
  if (hours || (days && minutes)) timeParts.push(`${hours} hr`)
  if (minutes) timeParts.push(`${minutes} min`)
  return timeParts.join(' ')
}
