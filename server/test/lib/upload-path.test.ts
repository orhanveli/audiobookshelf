import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { libraryItemContainingUpload, lookupUploadDirectory, UploadError, UPLOAD_INVALID_PATH_MESSAGE } from '../../src/lib/upload-path'

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'abs-upload-path-'))
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

// A lookup that records the paths it was asked for and finds an item only at `itemPath`.
function finder(itemPath: string | null, title: string | null = 'Item') {
  const asked: string[][] = []
  const find = async (paths: string[]) => {
    asked.push(paths)
    return itemPath && paths.includes(itemPath) ? { title } : undefined
  }
  return { find, asked }
}

describe('libraryItemContainingUpload', () => {
  test('asks for the parent and grandparent folders only, and nothing for a top-level directory', async () => {
    const { find, asked } = finder(join(folder, 'Author'))
    expect(await libraryItemContainingUpload(folder, join(folder, 'Author', 'Series', 'Book'), find)).toEqual({ title: 'Item' })
    expect(await libraryItemContainingUpload(folder, join(folder, 'Book'), find)).toBeUndefined()
    expect(asked).toEqual([[join(folder, 'Author', 'Series'), join(folder, 'Author')]])
  })
})

describe('lookupUploadDirectory', () => {
  test('a directory outside the library folder is a 400 UploadError, before any lookup', async () => {
    const { find, asked } = finder(null)
    const error = await lookupUploadDirectory(folder, join(folder, '..', 'elsewhere'), find).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UploadError)
    expect([(error as UploadError).statusCode, (error as UploadError).message]).toEqual([400, UPLOAD_INVALID_PATH_MESSAGE])
    expect(asked).toEqual([])
  })

  test('an existing directory exists without a lookup; otherwise a parent item exists with its title ("" for none)', async () => {
    mkdirSync(join(folder, 'Here'))
    expect(await lookupUploadDirectory(folder, join(folder, 'Here'), finder(null).find)).toEqual({ exists: true })
    expect(await lookupUploadDirectory(folder, join(folder, 'Author', 'Book'), finder(join(folder, 'Author'), null).find)).toEqual({ exists: true, libraryItemTitle: '' })
    expect(await lookupUploadDirectory(folder, join(folder, 'Author', 'Book'), finder(null).find)).toEqual({ exists: false })
  })
})
