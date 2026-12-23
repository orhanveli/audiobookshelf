import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs'
import * as fsPromises from 'node:fs/promises'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { Hono } from 'hono'
import type { AppEnv } from '../../src/app'
import { receiveUpload, removeUploadTempFiles, requireUploadPermission, sweepUploadTempFiles } from '../../src/http/upload'

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'abs-upload-'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const BOUNDARY = '----abs-test-boundary'
const text = (s: string) => new TextEncoder().encode(s)
const part = (name: string, value: string) => text(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
const filePart = (name: string, filename: string, type: string) => text(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`)
const fileBlock = (name: string, filename: string, content: string) => [filePart(name, filename, 'text/plain'), text(`${content}\r\n`)]
const end = text(`--${BOUNDARY}--\r\n`)

/** A multipart body that exists only one chunk at a time. */
function multipart(parts: Uint8Array[], fileMegabytes = 0): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(1024 * 1024).fill(0x61)
  const queue = [...parts]
  let sent = 0
  return new ReadableStream({
    pull(controller) {
      if (queue.length) return controller.enqueue(queue.shift()!)
      if (sent < fileMegabytes) {
        sent++
        return controller.enqueue(chunk)
      }
      if (fileMegabytes) controller.enqueue(text('\r\n'))
      controller.enqueue(end)
      controller.close()
    }
  })
}

function post(handler: (c: import('hono').Context<AppEnv>) => Promise<Response> | Response, body: ReadableStream<Uint8Array>, user?: object) {
  const app = new Hono<AppEnv>()
  app.use(async (c, next) => {
    if (user) c.set('user', user as never)
    await next()
  })
  app.post('/up', requireUploadPermission, handler)
  return app.request('/up', { method: 'POST', body, headers: { 'content-type': `multipart/form-data; boundary=${BOUNDARY}` }, duplex: 'half' } as RequestInit)
}
const uploader = { username: 'u', isActive: true, permissions: { upload: true } }

describe('receiveUpload', () => {
  test('a 300 MB file streams to tmpDir with the right size and RSS stays flat', async () => {
    const tmpDir = join(dir, 'big')
    let result: Awaited<ReturnType<typeof receiveUpload>> | undefined
    Bun.gc(true)
    const before = process.memoryUsage.rss()
    let peak = before
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 20)
    const res = await post(
      async (c) => {
        result = await receiveUpload(c, { tmpDir })
        return c.text('ok')
      },
      multipart([part('title', 'Ünï Ж 日本 – Title'), filePart('0', 'Book Ünï.m4b', 'audio/mp4')], 300),
      uploader
    )
    clearInterval(timer)
    expect(res.status).toBe(200)
    const file = result!.files['0']![0]!
    expect(file.size).toBe(300 * 1024 * 1024)
    expect(statSync(file.tempFilePath).size).toBe(300 * 1024 * 1024)
    expect([file.name, file.mimetype]).toEqual(['Book Ünï.m4b', 'audio/mp4'])
    expect(file.tempFilePath).toMatch(/\/tmp-\d+-\d+$/)
    expect(result!.fields.title).toBe('Ünï Ж 日本 – Title')
    expect(peak - before).toBeLessThan(100 * 1024 * 1024)
    await file.mv(join(dir, 'moved.m4b'))
    expect([existsSync(file.tempFilePath), statSync(join(dir, 'moved.m4b')).size]).toEqual([false, 300 * 1024 * 1024])
  }, 60_000)

  test('fields, several files under one name, an empty file input is dropped, Object.prototype names are ignored (prototype is not one)', async () => {
    const tmpDir = join(dir, 'multi')
    let result: Awaited<ReturnType<typeof receiveUpload>> | undefined
    const res = await post(
      async (c) => {
        result = await receiveUpload(c, { tmpDir })
        return c.text('ok')
      },
      multipart([
        part('a', '1'), part('__proto__', 'x'),
        ...fileBlock('f', 'one.txt', 'first'),
        ...fileBlock('__proto__', 'evil.txt', 'x'), ...fileBlock('constructor', 'evil2.txt', 'y'), ...fileBlock('prototype', 'evil3.txt', 'z'),
        ...fileBlock('f', 'two.txt', 'second'),
        filePart('empty', '', 'application/octet-stream'), text('\r\n'),
        part('b', '2')
      ]),
      uploader
    )
    expect(res.status).toBe(200)
    expect(result!.fields).toEqual({ a: '1', b: '2' })
    expect(Object.keys(result!.files)).toEqual(['f', 'prototype'])
    expect(result!.files.f!.map((f) => [f.name, f.size, readFileSync(f.tempFilePath, 'utf8')])).toEqual([['one.txt', 5, 'first'], ['two.txt', 6, 'second']])
    expect(readdirSync(tmpDir)).toHaveLength(3) // the empty one was removed, __proto__ and constructor never got a file
    await removeUploadTempFiles(result!.files)
    expect(readdirSync(tmpDir)).toHaveLength(0)
  })

  test('every Object.prototype name is dropped, as express-fileupload isSafeFromPollution (P2-R28)', async () => {
    let result: Awaited<ReturnType<typeof receiveUpload>> | undefined
    await post(
      async (c) => ((result = await receiveUpload(c, { tmpDir: join(dir, 'proto') })), c.text('ok')),
      multipart([part('toString', 'x'), part('hasOwnProperty', 'y'), part('keep', '1'), ...fileBlock('valueOf', 'evil.txt', 'z')]),
      uploader
    )
    expect(result!.fields).toEqual({ keep: '1' })
    expect(Object.keys(result!.files)).toEqual([])
  })

  test("a repeated field becomes an array (express-fileupload's buildFields); an empty first value is replaced", async () => {
    let result: Awaited<ReturnType<typeof receiveUpload>> | undefined
    await post(
      async (c) => ((result = await receiveUpload(c, { tmpDir: join(dir, 'repeat') })), c.text('ok')),
      multipart([part('t', 'a'), part('t', 'b'), part('t', 'c'), part('e', ''), part('e', 'x'), part('l', 'y'), part('l', ''), part('one', '1')]),
      uploader
    )
    expect(result!.fields).toEqual({ t: ['a', 'b', 'c'], e: 'x', l: ['y', ''], one: '1' })
  })

  test('mv across an existing destination replaces it; the parent folder is not created (legacy)', async () => {
    const tmpDir = join(dir, 'mv')
    let result: Awaited<ReturnType<typeof receiveUpload>> | undefined
    await post(async (c) => ((result = await receiveUpload(c, { tmpDir })), c.text('ok')), multipart(fileBlock('f', 'a.txt', 'new')), uploader)
    writeFileSync(join(dir, 'dest.txt'), 'old')
    await result!.files.f![0]!.mv(join(dir, 'dest.txt'))
    expect(readFileSync(join(dir, 'dest.txt'), 'utf8')).toBe('new')
    await post(async (c) => ((result = await receiveUpload(c, { tmpDir })), c.text('ok')), multipart(fileBlock('f', 'a.txt', 'x')), uploader)
    await expect(result!.files.f![0]!.mv(join(dir, 'no', 'such', 'dir', 'a.txt'))).rejects.toThrow()
  })

  test('a truncated body rejects and leaves no temp file', async () => {
    const tmpDir = join(dir, 'broken')
    let error: unknown
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(filePart('f', 'x.bin', 'application/octet-stream'))
        controller.enqueue(text('partial'))
        controller.close()
      }
    })
    await post(async (c) => (await receiveUpload(c, { tmpDir }).catch((e) => (error = e)), c.text('done')), broken, uploader)
    expect(error).toBeInstanceOf(Error)
    expect(readdirSync(tmpDir)).toHaveLength(0)
  })

  describe('a failed upload rejects only once its temp files are closed and removed', () => {
    const realCreate = fs.createWriteStream
    /** Runs one upload that must fail; what is on disk and still open is read in the tick `receiveUpload` rejects. */
    async function failedUpload(name: string, body: ReadableStream<Uint8Array>, onCreate?: (out: fs.WriteStream, index: number) => void) {
      const tmpDir = join(dir, name)
      const outs: fs.WriteStream[] = []
      const spy = spyOn(fs, 'createWriteStream').mockImplementation(((path: string) => {
        const out = realCreate(path)
        outs.push(out)
        onCreate?.(out, outs.length - 1)
        return out
      }) as never)
      let result: { message: string; left: string[]; open: number } | undefined
      try {
        await post(async (c) => {
          await receiveUpload(c, { tmpDir }).catch((e: Error) => (result = { message: e.message, left: readdirSync(tmpDir), open: outs.filter((out) => !out.closed).length }))
          return c.text('done')
        }, body, uploader)
      } finally {
        spy.mockRestore()
      }
      return { ...result!, created: outs.length }
    }
    const bodyOf = (parts: Uint8Array[], finish: (controller: ReadableStreamDefaultController<Uint8Array>) => void) => {
      const queue = [...parts]
      return new ReadableStream<Uint8Array>({ pull: (controller) => (queue.length ? controller.enqueue(queue.shift()!) : finish(controller)) })
    }
    const megabyte = new Uint8Array(1024 * 1024).fill(0x61)
    const open = [filePart('f', 'x.bin', 'application/octet-stream'), megabyte]

    test('truncated in the second file', async () => {
      expect(await failedUpload('cut', bodyOf([...fileBlock('f', 'one.txt', 'first'), ...open], (c) => c.close()))).toEqual({ message: 'Unexpected end of form', left: [], open: 0, created: 2 })
    })
    test('the client goes away (the body stream errors)', async () => {
      expect(await failedUpload('abort', bodyOf([...fileBlock('f', 'one.txt', 'first'), ...open], (c) => c.error(new Error('aborted'))))).toEqual({ message: 'aborted', left: [], open: 0, created: 2 })
    }, 2000)
    test('a malformed part header after a file', async () => {
      const bad = text(`--${BOUNDARY}\r\nbad header\x00\r\n\r\n`)
      expect(await failedUpload('malformed', bodyOf([...fileBlock('f', 'one.txt', 'first'), bad], (c) => c.close()))).toEqual({ message: 'Malformed part header', left: [], open: 0, created: 1 })
    })
    test('the disk fills up in the second file', async () => {
      const full = (out: fs.WriteStream, index: number) => void (index === 1 && out.on('open', () => out.destroy(new Error('ENOSPC'))))
      expect(await failedUpload('full', multipart([...fileBlock('f', 'one.txt', 'first'), filePart('f', 'x.bin', 'application/octet-stream')], 8), full)).toEqual({ message: 'ENOSPC', left: [], open: 0, created: 2 })
    }, 2000)
    test('truncated in a part whose field name is ignored: rejects, no uncaught stream error', async () => {
      expect(await failedUpload('ignored', bodyOf([filePart('__proto__', 'x.bin', 'text/plain'), megabyte], (c) => c.close()))).toEqual({ message: 'Unexpected end of form', left: [], open: 0, created: 0 })
    })

    test.each([['EACCES', 1], ['ENOENT', 0]])('a temp file that cannot be removed (%s): the upload error is still the one thrown, %i warning(s)', async (code, warnings) => {
      const warn = spyOn(console, 'warn').mockImplementation(() => {})
      const unlink = spyOn(fsPromises, 'unlink').mockImplementation(async () => Promise.reject(Object.assign(new Error(`${code}: no unlink`), { code })))
      try {
        const { message, left } = await failedUpload(`unlink-${code}`, bodyOf(open, (c) => c.close()))
        expect([message, left.length]).toEqual(['Unexpected end of form', 1])
        expect(warn.mock.calls.map((call) => call[1])).toEqual(warnings ? [`[FileUpload] Failed to remove upload temp file "${join(dir, `unlink-${code}`, left[0]!)}": ${code}: no unlink`] : [])
      } finally {
        unlink.mockRestore()
        warn.mockRestore()
      }
    })

    test('a real connection dropped mid-upload', async () => {
      const tmpDir = join(dir, 'dropped')
      const { promise, resolve } = Promise.withResolvers<string[]>()
      const app = new Hono<AppEnv>().post('/up', async (c) => {
        await receiveUpload(c, { tmpDir }).catch(() => resolve(readdirSync(tmpDir)))
        return c.text('done')
      })
      const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch })
      const socket = connect(server.port!, '127.0.0.1')
      try {
        socket.write(`POST /up HTTP/1.1\r\nHost: x\r\nContent-Type: multipart/form-data; boundary=${BOUNDARY}\r\nContent-Length: 90000000\r\n\r\n`)
        for (const chunk of open) socket.write(chunk)
        while (!existsSync(tmpDir) || !readdirSync(tmpDir).length) await Bun.sleep(5) // the server is writing the file
        socket.destroy()
        expect(await promise).toEqual([])
      } finally {
        socket.destroy()
        await server.stop(true)
      }
    }, 3000)
  })

  test('a temp-file write that fails mid-upload rejects instead of hanging (the part is drained, busboy closes)', async () => {
    const tmpDir = join(dir, 'enospc')
    let writes = 0
    // A disk that fills up after a few chunks: the write fails while the pipe waits for 'drain'.
    const full = spyOn(fs, 'createWriteStream').mockImplementation((() =>
      new Writable({
        highWaterMark: 1024,
        write(_chunk, _enc, cb) {
          if (++writes > 3) return cb(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }))
          setTimeout(cb, 1)
        }
      })) as never)
    let error: unknown
    try {
      const res = await post(async (c) => (await receiveUpload(c, { tmpDir }).catch((e) => (error = e)), c.text('done')), multipart([filePart('f', 'x.bin', 'application/octet-stream')], 8), uploader)
      expect(await res.text()).toBe('done')
    } finally {
      full.mockRestore()
    }
    expect((error as NodeJS.ErrnoException).code).toBe('ENOSPC')
  }, 5000)
})

describe('requireUploadPermission', () => {
  const warn = () => spyOn(console, 'warn').mockImplementation(() => {})
  test.each([
    ['no upload permission', { username: 'guest', isActive: true, permissions: { upload: false } }],
    ['inactive', { username: 'gone', isActive: false, permissions: { upload: true } }],
    ['no user', undefined]
  ])('%s is 403 and the body is not read', async (_name, user) => {
    const spy = warn()
    let pulled = false
    const body = new ReadableStream<Uint8Array>({ pull: (controller) => ((pulled = true), controller.close()) }, { highWaterMark: 0 })
    let ran = false
    const res = await post(() => ((ran = true), new Response('no')), body, user)
    spy.mockRestore()
    expect([res.status, await res.text(), ran]).toEqual([403, 'Forbidden', false])
    expect(pulled).toBe(false)
  })
  test('logs who was refused', async () => {
    const spy = warn()
    await post(() => new Response('no'), multipart([]), { username: 'guest', isActive: true, permissions: {} })
    expect(spy.mock.calls.at(-1)![1]).toBe('User "guest" attempted to upload without permission')
    spy.mockRestore()
  })
})

describe('sweepUploadTempFiles', () => {
  test('removes tmp-* files only, and tolerates a missing folder', async () => {
    const tmpDir = join(dir, 'sweep')
    await receiveUpload({ req: { raw: new Request('http://x/', { method: 'POST' }) }, env: undefined } as never, { tmpDir }) // creates nothing: no body
    expect(existsSync(tmpDir)).toBe(false)
    await sweepUploadTempFiles(tmpDir) // missing: no error
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(tmpDir, 'tmp-folder'), { recursive: true })
    for (const name of ['tmp-1-100', 'tmp-2-200', 'comic-extract.cbz', 'other']) writeFileSync(join(tmpDir, name), 'x')
    const info = spyOn(console, 'info').mockImplementation(() => {})
    await sweepUploadTempFiles(tmpDir)
    expect(info.mock.calls.at(-1)![1]).toBe(`[FileUpload] Removed 2 leftover upload temp file(s) from "${tmpDir}"`)
    info.mockRestore()
    expect(readdirSync(tmpDir).sort()).toEqual(['comic-extract.cbz', 'other', 'tmp-folder'])
  })
})

describe('file.mv when rename fails (another mount)', () => {
  /** Uploads "new bytes" and moves it with `rename` failing, and `copyFile` too when `copyCode` is given. */
  async function moveAcrossMounts(dest: string, copyCode?: string) {
    let result: Awaited<ReturnType<typeof receiveUpload>> | undefined
    await post(async (c) => ((result = await receiveUpload(c, { tmpDir: join(dir, 'mounts') })), c.text('ok')), multipart(fileBlock('f', 'a.txt', 'new bytes')), uploader)
    const file = result!.files.f![0]!
    const fail = (name: 'rename' | 'copyFile', code: string) => spyOn(fsPromises, name).mockRejectedValue(Object.assign(new Error(code), { code }))
    const spies = [fail('rename', 'EXDEV'), ...(copyCode ? [fail('copyFile', copyCode)] : [])]
    try {
      const error = await file.mv(dest).then(() => null, (e: NodeJS.ErrnoException) => e.code)
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1)
      return { error, tempLeft: existsSync(file.tempFilePath) }
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  }

  test.each([undefined, 'EPERM', 'ENOTSUP'])('copyFile failing with %p: the bytes land in dest in place and the temp file goes', async (copyCode) => {
    const dest = join(dir, `mount-${copyCode}.txt`)
    writeFileSync(dest, 'reserved, longer than the upload')
    const { ino } = statSync(dest)
    expect(await moveAcrossMounts(dest, copyCode)).toEqual({ error: null, tempLeft: false })
    expect(readFileSync(dest, 'utf8')).toBe('new bytes')
    expect(statSync(dest).ino).toBe(ino)
  })

  test('the stream fails too: rejects, and the temp file stays', async () => {
    expect(await moveAcrossMounts(join(dir, 'no-such-dir', 'a.txt'), 'EPERM')).toEqual({ error: 'ENOENT', tempLeft: true })
  })
})
