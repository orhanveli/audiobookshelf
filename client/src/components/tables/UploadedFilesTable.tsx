import { useState } from 'react'
import { bytesPretty } from '@/lib/format'
import { useStrings } from '@/lib/i18n'
import type { UploadFile } from '@/lib/upload-helpers'

/** Legacy `tables/UploadedFilesTable.vue`: a collapsed bar with the file count; click to list name, size and type. */
export function UploadedFilesTable({ title, files = [], className }: { title?: string; files?: UploadFile[]; className?: string }) {
  const strings = useStrings()
  const [expand, setExpand] = useState(false)
  return (
    <div className={`w-full my-4 ${className ?? ''}`}>
      <div
        className="w-full bg-primary px-6 py-1 flex items-center cursor-pointer"
        onClick={(e) => {
          e.stopPropagation()
          setExpand((v) => !v)
        }}
      >
        <p className="pr-4">{title}</p>
        <span className="bg-black-400 rounded-xl py-0.5 px-2 text-sm font-mono">{files.length}</span>
        <div className="grow" />
        <div className={`cursor-pointer h-9 w-9 rounded-full hover:bg-black-400 flex justify-center items-center duration-500 ${expand ? 'transform rotate-180' : ''}`}>
          <span className="material-symbols text-3xl">expand_more</span>
        </div>
      </div>
      <div className="w-full" style={expand ? undefined : { display: 'none' }}>
        <table className="text-sm tracksTable">
          <tbody>
            <tr>
              <th className="text-left">{strings.LabelFilename}</th>
              <th className="text-left">{strings.LabelSize}</th>
              <th className="text-left">{strings.LabelType}</th>
            </tr>
            {files.map((file, i) => (
              <tr key={`${file.filepath ?? file.name}-${i}`}>
                <td className="pl-2">{file.name}</td>
                <td className="font-mono">{bytesPretty(file.size)}</td>
                {/* Vue printed `false` for a dropped unsupported file (PORTING.md Task 14) */}
                <td>{file.filetype === undefined ? '' : String(file.filetype)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
