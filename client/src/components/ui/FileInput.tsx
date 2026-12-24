import { useImperativeHandle, useRef, type ReactNode, type Ref } from 'react'
import { Btn } from './Btn'
import { IconBtn } from './IconBtn'

/** Legacy `ui/FileInput.vue`: a button (an icon button below `md`) that picks one file. `ref.reset()` clears the input. */
export function FileInput({ accept = '.png, .jpg, .jpeg, .webp', onChange, className, children, ref }: { accept?: string; onChange: (file: File) => void; className?: string; children?: ReactNode; ref?: Ref<{ reset: () => void }> }) {
  const inputRef = useRef<HTMLInputElement>(null)
  useImperativeHandle(ref, () => ({ reset: () => inputRef.current && (inputRef.current.value = '') }), [])
  const clickUpload = () => inputRef.current?.click()
  return (
    <div className={className}>
      <input
        ref={inputRef}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) onChange(file)
        }}
      />
      <Btn onClick={clickUpload} color="bg-primary" className="hidden md:block w-full">
        {children}
      </Btn>
      <IconBtn onClick={clickUpload} icon="upload" className="block md:hidden" />
    </div>
  )
}
