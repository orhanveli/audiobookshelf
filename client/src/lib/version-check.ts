import { useQuery } from '@tanstack/react-query'
import { queryClient } from '@/api/query-client'
import { CLIENT_VERSION } from '@/config'
import { apiFetch } from './http'

// Port of legacy plugins/version.js and the root `checkForUpdate` action. Owner decision: keep the upstream releases URL.

export interface ReleaseVersion {
  name: string
  total: number
  version: string
  major: number
  minor: number
  patch: number
  preRelease: string | null
  pubdate: Date
  changelog: string
}

export interface VersionData {
  hasUpdate: boolean
  latestVersion: string
  githubTagUrl: string
  currentVersion: string
  releasesToShow: ReleaseVersion[]
}

const VERSION_CHECK_BUFF = 1000 * 60 * 5 // 5 minutes
export const versionDataKey = ['versionData'] as const

function parseSemver(ver: string | null | undefined): Omit<ReleaseVersion, 'pubdate' | 'changelog'> | null {
  if (!ver) return null
  const groups = ver.match(/^v((([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?)(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?)$/)
  if (groups && groups.length > 6) {
    const total = Number(groups[3]) * 10000 + Number(groups[4]) * 100 + Number(groups[5])
    if (isNaN(total)) return null
    return { name: ver, total, version: groups[2], major: Number(groups[3]), minor: Number(groups[4]), patch: Number(groups[5]), preRelease: groups[6] || null }
  }
  return null
}

async function getReleases(): Promise<ReleaseVersion[]> {
  try {
    const releases = await apiFetch<{ tag_name: string; published_at: string; body: string }[]>('https://api.github.com/repos/advplyr/audiobookshelf/releases')
    return releases.flatMap((release) => {
      const ver = parseSemver(release.tag_name)
      return ver ? [{ ...ver, pubdate: new Date(release.published_at), changelog: release.body }] : []
    })
  } catch (error) {
    console.error('Failed to get releases', error)
    return []
  }
}

/** Legacy `plugins/version.js` `checkForUpdate`: compares the GitHub releases with this client's version. */
export async function fetchVersionData(): Promise<VersionData | null> {
  const releases = await getReleases()
  if (!releases.length) return null
  const current = releases.find((r) => r.version == CLIENT_VERSION)
  if (!current) return null
  const latest = releases[0]
  return {
    hasUpdate: latest.total > current.total,
    latestVersion: latest.version,
    githubTagUrl: `https://github.com/advplyr/audiobookshelf/releases/tag/v${latest.version}`,
    currentVersion: current.version,
    releasesToShow: releases.filter((r) => r.major == current.major && r.minor == current.minor && r.total <= current.total)
  }
}

function readSavedVersionData(): VersionData | null {
  const saved = localStorage.getItem('versionData')
  if (!saved) return null
  try {
    return JSON.parse(saved) as VersionData
  } catch (error) {
    console.error('Failed to parse version data', error)
    localStorage.removeItem('versionData')
    return null
  }
}

/**
 * Legacy root `checkForUpdate` action: checks at most every 5 minutes (localStorage `lastVerCheck` / `versionData`).
 * Resolves `hasUpdate` after a fresh check, `false` when it failed, `null` when the cached data was used.
 */
export async function checkForUpdate(): Promise<boolean | null> {
  const lastVerCheck = localStorage.getItem('lastVerCheck') || 0
  const saved = readSavedVersionData()
  let shouldCheck = Date.now() - Number(lastVerCheck) > VERSION_CHECK_BUFF
  // Legacy compares `version`, which saved version data never has, so it re-checks on every call while data is saved (ledger row).
  const savedVersion = (saved as { version?: string } | null)?.version
  if (!shouldCheck && saved && (savedVersion !== CLIENT_VERSION || !saved.releasesToShow)) shouldCheck = true

  if (shouldCheck) {
    try {
      const res = await fetchVersionData()
      if (res) {
        localStorage.setItem('lastVerCheck', String(Date.now()))
        localStorage.setItem('versionData', JSON.stringify(res))
        queryClient.setQueryData(versionDataKey, res)
      }
      return !!res?.hasUpdate
    } catch (error) {
      console.error('Update check failed', error)
      return false
    }
  }
  if (saved) queryClient.setQueryData(versionDataKey, saved)
  return null
}

/** The last version data (`checkForUpdate` writes it); reads localStorage `versionData` until then. */
export function useVersionData() {
  return useQuery({ queryKey: versionDataKey, queryFn: readSavedVersionData, staleTime: VERSION_CHECK_BUFF })
}
