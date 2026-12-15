import './LazyFolderChooser.css'
import { useEffect, useState } from 'react'
import { api } from '@/lib/http'
import { useStrings } from '@/lib/i18n'
import { toast } from '@/lib/toast'
import { Btn } from '../../ui/Btn'
import { LoadingIndicator } from '../../ui/LoadingIndicator'

interface Dir {
  path: string
  dirname: string
  level: number
}

/** Legacy `LazyFolderChooser.vue`: a two-column filesystem browser backed by `GET /api/filesystem?path=&level=`. */
export function LazyFolderChooser({ paths = [], onBack, onSelect }: { paths?: string[]; onBack: () => void; onSelect: (fullPath: string) => void }) {
  const strings = useStrings()
  const [initialLoad, setInitialLoad] = useState(true)
  const [loadingDirs, setLoadingDirs] = useState(false)
  const [isPosix, setIsPosix] = useState(true)
  const [rootDirs, setRootDirs] = useState<Dir[]>([])
  const [directories, setDirectories] = useState<Dir[]>([])
  const [subdirs, setSubdirs] = useState<Dir[]>([])
  const [selectedPath, setSelectedPath] = useState('')
  const [level, setLevel] = useState(0)

  const fetchDirs = async (path: string, lvl: number): Promise<Dir[]> => {
    setLoadingDirs(true)
    try {
      const data = await api.get<{ posix?: boolean; directories: Dir[] }>('/api/filesystem', { query: { path, level: lvl } })
      setIsPosix(!!data.posix)
      return data.directories
    } catch (error) {
      console.error('Failed to get filesystem paths', error)
      toast.error(strings.ToastFailedToLoadData)
      return []
    } finally {
      setLoadingDirs(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void fetchDirs('', 0).then((dirs) => {
      if (cancelled) return
      setInitialLoad(false)
      setRootDirs(dirs)
      setDirectories(dirs)
      setSubdirs([])
      setSelectedPath('')
    })
    return () => {
      cancelled = true
    }
    // Runs once on mount, like legacy `mounted`.
  }, [])

  const isUsed = (d: Dir) => !!paths.find((path) => path.endsWith(d.path))

  const goBack = async () => {
    const splitPaths = selectedPath.replace(/^\//, '').split('/')
    let lookupPath = ''
    if (splitPaths.length > 2) lookupPath = splitPaths.slice(0, -2).join('/')
    let previousPath = splitPaths.slice(0, -1).join('/')
    if (!isPosix) {
      // For windows drives add a trailing slash. e.g. C:/
      if (lookupPath.endsWith(':')) lookupPath += '/'
      if (previousPath.endsWith(':')) previousPath += '/'
    } else {
      if (previousPath) previousPath = '/' + previousPath
      if (lookupPath) lookupPath = '/' + lookupPath
    }
    const newLevel = level - 1
    setLevel(newLevel)
    setSubdirs(directories)
    setSelectedPath(previousPath)
    setDirectories(await fetchDirs(lookupPath, newLevel))
  }

  const selectDir = async (dir: Dir) => {
    if (isUsed(dir)) return
    setSelectedPath(dir.path)
    setLevel(dir.level)
    setSubdirs(await fetchDirs(dir.path, dir.level + 1))
  }

  const selectSubDir = async (dir: Dir) => {
    if (isUsed(dir)) return
    setSelectedPath(dir.path)
    setLevel(dir.level)
    setDirectories(subdirs)
    setSubdirs(await fetchDirs(dir.path, dir.level + 1))
  }

  const selectFolder = () => {
    if (!selectedPath) return void console.error('No Selected path')
    if (paths.find((p) => p.startsWith(selectedPath))) return void toast.error('Oops, you cannot add a parent directory of a folder already added')
    onSelect(selectedPath)
    setSelectedPath('')
  }

  const rowClass = (extra: string) => `dir-item w-full p-1 cursor-pointer flex items-center hover:text-white text-gray-200 hover:bg-white/10 ${extra}`
  const folderIcon = (
    <span className="material-symbols fill text-yellow-200" style={{ fontSize: '1.2rem' }}>
      folder
    </span>
  )

  return (
    <div className="w-full h-full bg-bg absolute top-0 left-0 px-4 py-4 z-10">
      <div className="flex items-center py-1 mb-2">
        <button type="button" aria-label={strings.ButtonBack} className="material-symbols text-3xl cursor-pointer hover:text-gray-300" onClick={onBack}>
          arrow_back
        </button>
        <p className="px-4 text-xl">{strings.HeaderChooseAFolder}</p>
      </div>
      {rootDirs.length > 0 ? (
        <>
          <div className="w-full bg-primary/70 py-1 px-4 mb-2">
            <p className="font-mono truncate">{selectedPath || '/'}</p>
          </div>
          <div className="relative flex bg-primary/50 p-4 folder-container">
            <div className="w-1/2 border-r border-bg h-full overflow-y-auto">
              {level > 0 && (
                <div className="w-full p-1 cursor-pointer flex items-center hover:bg-white/10" onClick={() => void goBack()}>
                  {folderIcon}
                  <p className="text-base font-mono px-2">..</p>
                </div>
              )}
              {directories.map((dir) => (
                <div key={dir.path} className={rowClass(`${dir.path === selectedPath ? 'dir-selected' : ''} ${isUsed(dir) ? 'dir-used' : ''}`)} onClick={() => void selectDir(dir)}>
                  {folderIcon}
                  <p className="text-base font-mono px-2 truncate">{dir.dirname}</p>
                  {dir.path === selectedPath && (
                    <span className="material-symbols" style={{ fontSize: '1.1rem' }}>
                      arrow_right
                    </span>
                  )}
                </div>
              ))}
            </div>
            <div className="w-1/2 h-full overflow-y-auto">
              {subdirs.map((dir) => (
                <div key={dir.path} className={rowClass(isUsed(dir) ? 'dir-used' : '')} onClick={() => void selectSubDir(dir)}>
                  {folderIcon}
                  <p className="text-base font-mono px-2 truncate">{dir.dirname}</p>
                </div>
              ))}
            </div>
            {loadingDirs && (
              <div className="absolute inset-0 w-full h-full flex items-center justify-center bg-black/10">
                <LoadingIndicator />
              </div>
            )}
          </div>
        </>
      ) : initialLoad ? (
        <div className="py-12 text-center">
          <p>{strings.MessageLoadingFolders}</p>
        </div>
      ) : (
        <div className="py-12 text-center max-w-sm mx-auto">
          <p className="text-lg mb-2">{strings.MessageNoFoldersAvailable}</p>
          <p className="text-gray-300 mb-2">{strings.NoteFolderPicker}</p>
        </div>
      )}

      <div className="w-full py-2">
        <Btn disabled={!selectedPath} color="bg-primary" className="w-full mt-2" onClick={selectFolder}>
          {strings.ButtonSelectFolderPath}
        </Btn>
      </div>
    </div>
  )
}
