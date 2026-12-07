/** Client-controlled text in a log line: control characters become spaces so it cannot forge a second line. */
export const logName = (name: string): string => name.replace(/[\x00-\x1f\x7f]/g, ' ')
