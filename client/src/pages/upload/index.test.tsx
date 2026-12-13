import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadWithProgress } from '@/api/upload'
import { ApiError } from '@/lib/http'
import { toast } from '@/lib/toast'
import { useLibraryStore } from '@/stores/library'
import { makeLibrary, makeUser } from '@/test/app'
import { apiPath, server } from '@/test/msw'
import { renderWithProviders } from '@/test/render'
import { Page } from './index'

vi.mock('@/api/upload', () => ({ uploadWithProgress: vi.fn() }))

const libraries = [makeLibrary('lib-b', { name: 'Books', mediaType: 'book', provider: 'audible', folders: [{ id: 'f1', fullPath: '/audiobooks', libraryId: 'lib-b' } as never, { id: 'f2', fullPath: '/more', libraryId: 'lib-b' } as never] }), makeLibrary('lib-p', { name: 'Pods', mediaType: 'podcast', provider: 'itunes', folders: [{ id: 'f3', fullPath: '/podcasts', libraryId: 'lib-p' } as never] })]

function picked(path: string, size = 100): File {
  const file = new File([new Uint8Array(size)], path.split('/').pop()!)
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

function setup(currentLibraryId = 'lib-b') {
  useLibraryStore.setState({ currentLibraryId })
  const pathChecks: unknown[] = []
  const searches: string[] = []
  server.use(
    http.get(apiPath('/api/libraries'), () => HttpResponse.json({ libraries })),
    http.get(apiPath('/api/search/providers'), () =>
      HttpResponse.json({
        providers: {
          books: [
            { value: 'google', text: 'Google Books' },
            { value: 'audible', text: 'Audible.com' }
          ],
          booksCovers: [],
          podcasts: [{ value: 'itunes', text: 'iTunes' }]
        }
      })
    ),
    http.post(apiPath('/api/filesystem/pathexists'), async ({ request }) => {
      const body = (await request.json()) as { directory: string }
      pathChecks.push(body)
      return HttpResponse.json(body.directory.includes('Taken') ? { exists: true } : { exists: false })
    }),
    http.get(apiPath('/api/search/books'), ({ request }) => {
      searches.push(new URL(request.url).search)
      return HttpResponse.json([{ title: 'Fetched Title', author: 'Fetched Author', series: [{ series: 'Fetched Series' }] }])
    })
  )
  return { pathChecks, searches, ...renderWithProviders(<Page />, { session: { user: makeUser() } }) }
}

beforeEach(() => {
  vi.mocked(uploadWithProgress).mockReset()
})

describe('upload page', () => {
  it('defaults to the current library and its first folder; switching library resets the folder and hides auto-fetch for podcasts', async () => {
    const { user } = setup()
    expect(await screen.findByRole('button', { name: 'Library: Books' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Folder: /audiobooks' })).toBeInTheDocument()
    expect(screen.getByDisplayValue('book')).toBeInTheDocument()
    expect(screen.getByText('Auto Fetch Metadata')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Provider: Audible.com' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Library: Books' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Pods' }))
    expect(await screen.findByRole('button', { name: 'Folder: /podcasts' })).toBeInTheDocument()
    expect(screen.getByDisplayValue('podcast')).toBeInTheDocument()
    expect(screen.queryByText('Auto Fetch Metadata')).toBeNull()
  })

  it('picked folder: one card per item; Upload checks each path, then sends the legacy FormData per item with progress', async () => {
    let finish: (v: unknown) => void = () => {}
    vi.mocked(uploadWithProgress).mockImplementation((_path, _form, onProgress) => {
      onProgress(50, 200)
      return new Promise((resolve) => (finish = resolve))
    })
    const { user, pathChecks } = setup()
    await screen.findByRole('button', { name: 'Folder: /audiobooks' })
    await user.upload(screen.getByTestId('upload-folder'), [picked('Author A/Series S/Book One/01.mp3'), picked('Author A/Series S/Book One/cover.jpg'), picked('Author A/Book Two/b.m4b', 5)])
    expect(await screen.findByText('2 items')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Book One')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Series S')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Author A/Series S/Book One')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Author A/Book Two')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(1))
    expect(pathChecks).toEqual([
      { directory: 'Author A/Series S/Book One', folderPath: '/audiobooks' },
      { directory: 'Author A/Book Two', folderPath: '/audiobooks' }
    ])
    const [path, form] = vi.mocked(uploadWithProgress).mock.calls[0]
    expect(path).toBe('/api/upload')
    expect([...form.keys()]).toEqual(['title', 'author', 'series', 'library', 'folder', '0', '1'])
    expect([form.get('title'), form.get('author'), form.get('series'), form.get('library'), form.get('folder')]).toEqual(['Book One', 'Author A', 'Series S', 'lib-b', 'f1'])
    expect([(form.get('0') as File).name, (form.get('1') as File).name]).toEqual(['01.mp3', 'cover.jpg'])
    expect(await screen.findByText('25% (50 Bytes / 200 Bytes)')).toBeInTheDocument()

    finish(null)
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalledTimes(2))
    finish(null)
    expect(await screen.findByText(/"Book Two"/)).toBeInTheDocument()
    expect(screen.getByText(/"Book One"/).textContent).toContain('Successfully Uploaded!')
    expect(screen.getAllByRole('button', { name: 'Reset' })).toHaveLength(2)
  })

  it('an existing path is reported and not uploaded; a failed upload shows the server text', async () => {
    vi.mocked(uploadWithProgress).mockRejectedValue(new ApiError(new Response(null, { status: 500 }), 'Path already exists'))
    const error = vi.spyOn(toast, 'error')
    const { user } = setup()
    await screen.findByRole('button', { name: 'Folder: /audiobooks' })
    await user.upload(screen.getByTestId('upload-folder'), [picked('Taken/Book/a.mp3'), picked('Free/Book/b.mp3')])
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(screen.getByText(/Failed to upload/)).toBeInTheDocument())
    expect(error).toHaveBeenCalledWith('Filepath "/audiobooks/Taken/Book" already exists on server')
    expect(error).toHaveBeenCalledWith('Path already exists')
    expect(uploadWithProgress).toHaveBeenCalledTimes(1)
    expect(vi.mocked(uploadWithProgress).mock.calls[0][1].get('title')).toBe('Book')
  })

  it('a value from the folder name is sent untrimmed; what the user types is trimmed (legacy v-model.trim)', async () => {
    vi.mocked(uploadWithProgress).mockResolvedValue(null)
    const { user, pathChecks } = setup()
    await screen.findByRole('button', { name: 'Folder: /audiobooks' })
    await user.upload(screen.getByTestId('upload-folder'), [picked('Author A/Book One /a.mp3')])
    const series = await screen.findByLabelText(/^Series/)
    await user.type(series, ' Saga  ')
    expect(series).toHaveValue(' Saga  ')
    await user.click(screen.getByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalled())
    const form = vi.mocked(uploadWithProgress).mock.calls[0][1]
    expect([form.get('title'), form.get('author'), form.get('series')]).toEqual(['Book One ', 'Author A', 'Saga'])
    expect(pathChecks).toHaveLength(1)
  })

  it('a podcast library sends no author or series, and the directory is the title', async () => {
    vi.mocked(uploadWithProgress).mockResolvedValue(null)
    const { user, pathChecks } = setup('lib-p')
    await screen.findByRole('button', { name: 'Folder: /podcasts' })
    await user.upload(screen.getByTestId('upload-folder'), [picked('Shows/My Pod/ep1.mp3')])
    await user.click(await screen.findByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(uploadWithProgress).toHaveBeenCalled())
    expect(pathChecks).toEqual([{ directory: 'My Pod', folderPath: '/podcasts' }])
    expect([...vi.mocked(uploadWithProgress).mock.calls[0][1].keys()]).toEqual(['title', 'library', 'folder', '0'])
  })

  it('auto fetch metadata: each new card searches with its title, author and the provider, and takes the best match', async () => {
    const { user, searches } = setup()
    await screen.findByRole('button', { name: 'Provider: Audible.com' })
    await user.click(screen.getByRole('switch', { name: 'Auto Fetch Metadata' }))
    await user.upload(screen.getByTestId('upload-folder'), [picked('Au/Title X/a.mp3')])
    expect(await screen.findByDisplayValue('Fetched Title')).toBeInTheDocument()
    expect(searches).toEqual(['?title=Title+X&author=Au&provider=audible'])
    expect(screen.getByDisplayValue('Fetched Series')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Fetched Author/Fetched Series/Fetched Title')).toBeInTheDocument()
  })

  it('a card without a title blocks the upload; files outside any item folder show the ignored-files warning', async () => {
    const error = vi.spyOn(toast, 'error')
    const { user } = setup()
    await screen.findByRole('button', { name: 'Folder: /audiobooks' })
    await user.upload(screen.getByTestId('upload-folder'), [picked('Au/T/a.mp3')])
    await user.clear(await screen.findByDisplayValue('T'))
    await user.click(screen.getByRole('button', { name: 'Upload' }))
    expect(error).toHaveBeenCalledWith('Some invalid items')
    expect(screen.getByText('Must have a title')).toBeInTheDocument()
    expect(uploadWithProgress).not.toHaveBeenCalled()

    await user.click(screen.getAllByRole('button', { name: 'Reset' })[0])
    await user.upload(screen.getByTestId('upload-folder'), [picked('Au/T/cover.jpg')])
    const warning = (await screen.findByText(/Unsupported files are ignored/)).closest('div') as HTMLElement
    expect(within(warning).getByText('Ignored Files')).toBeInTheDocument()
    expect(screen.getByText('No items found')).toBeInTheDocument()
  })
})
