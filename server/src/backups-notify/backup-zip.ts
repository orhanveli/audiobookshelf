import StreamZip from '../lib/node-stream-zip.cjs'

const MAX_DETAILS_SIZE = 1024 * 1024

export interface BackupZip {
  hasDatabase: boolean
  /** Null without a `details` entry. */
  detailsSize: number | null
  /** The lines of the `details` entry; null when there is none or it is over 1 MiB. */
  details: string[] | null
}

/** What a backup zip says about itself. Rejects for a file that is not a readable zip, a malicious entry name included. */
export async function readBackupZip(path: string): Promise<BackupZip> {
  const zip = new StreamZip.async({ file: path })
  try {
    const entries = await zip.entries()
    const hasDatabase = !!entries['absdatabase.sqlite']
    const entry = entries['details']
    if (!entry) return { hasDatabase, detailsSize: null, details: null }
    if (entry.size > MAX_DETAILS_SIZE) return { hasDatabase, detailsSize: entry.size, details: null }
    // The size in the zip's directory can be a lie, so the bytes are counted while unpacking.
    const chunks: Buffer[] = []
    let detailsSize = 0
    for await (const chunk of await zip.stream('details')) {
      detailsSize += chunk.length
      if (detailsSize > MAX_DETAILS_SIZE) return { hasDatabase, detailsSize, details: null }
      chunks.push(chunk)
    }
    return { hasDatabase, detailsSize, details: Buffer.concat(chunks).toString('utf8').split('\n') }
  } finally {
    await zip.close().catch(() => {})
  }
}
