import { Link } from '@tanstack/react-router'
import { useState, type CSSProperties, type MouseEvent } from 'react'
import { authorMatchPayload, setAuthorMatching, useAuthorsMatching } from '@/api/bookshelf'
import { useCurrentLibrary } from '@/api/libraries'
import type { Author } from '@/api/types/misc'
import { api } from '@/lib/http'
import { getString, useStrings } from '@/lib/i18n'
import { userCan } from '@/lib/permissions'
import { toast } from '@/lib/toast'
import { useSession } from '@/stores/session'
import { useUserSettings } from '@/stores/user-settings'
import { AuthorImage } from '../covers/AuthorImage'
import { Tooltip } from '../ui/Tooltip'
import { LoadingSpinner } from '../widgets/LoadingSpinner'

export interface AuthorCardProps {
  /** Legacy `authorMount`; null for the bookshelf's measuring card (legacy default). */
  author: (Author & { numBooks?: number }) | null
  width?: number
  height?: number
  /** Overrides the user's cover size (`bookshelfCoverSize / 120`). */
  sizeMultiplier?: number
  nameBelow?: boolean
  /** Legacy `@edit`. */
  onEdit?: (author: Author) => void
  className?: string
  style?: CSSProperties
}

const show = (visible: unknown): CSSProperties | undefined => (visible ? undefined : { display: 'none' })

/** Legacy `cards/AuthorCard.vue`. */
export function AuthorCard({ author: authorMount, width, height = 192, sizeMultiplier: sizeMultiplierProp, nameBelow = false, onEdit, className, style }: AuthorCardProps) {
  const strings = useStrings()
  // Legacy `_author`: `this.author || {}`
  const author = authorMount ?? ({ id: '', name: '' } as Author & { numBooks?: number })
  const userSizeMultiplier = useUserSettings((s) => s.settings.bookshelfCoverSize / 120)
  const sizeMultiplier = sizeMultiplierProp ?? userSizeMultiplier
  const userCanUpdate = useSession((s) => userCan(s.user, 'update'))
  const libraryProvider = useCurrentLibrary()?.provider || 'google'
  // Legacy `searching-author-<id>` bus event (the toolbar's match-all) and the card's own quick match
  const matchingElsewhere = useAuthorsMatching((s) => s.ids.includes(author.id))
  const [matching, setMatching] = useState(false)
  const [isHovering, setIsHovering] = useState(false)
  const searching = matching || matchingElsewhere

  const cardHeight = height * sizeMultiplier
  const cardWidth = width || cardHeight * 0.8
  const name = author.name || ''
  const numBooks = author.numBooks || 0

  const searchAuthor = async () => {
    setMatching(true)
    const response = await api.post<{ updated: boolean; author: Author }>(`/api/authors/${author.id}/match`, authorMatchPayload(author, libraryProvider)).catch((error: unknown) => {
      console.error('Failed', error)
      return null
    })
    if (!response) toast.error(getString('ToastAuthorNotFound', [name]))
    else if (response.updated) toast.success(response.author.imagePath ? strings.ToastAuthorUpdateSuccess : strings.ToastAuthorUpdateSuccessNoImageFound)
    else toast.info(strings.ToastNoUpdatesNecessary)
    setMatching(false)
    setAuthorMatching(author.id, false)
  }

  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    fn()
  }

  return (
    <div data-testid="root" className={`pb-3e ${className ?? ''}`} style={{ minWidth: cardWidth + 'px', maxWidth: cardWidth + 'px', ...style }}>
      <Link to="/author/$id" params={{ id: author.id }}>
        <div data-testid="card" onMouseOver={() => setIsHovering(true)} onMouseLeave={() => setIsHovering(false)}>
          <div data-testid="imageArea" style={{ height: cardHeight + 'px' }} className="bg-primary box-shadow-book rounded-md relative overflow-hidden">
            {/* Image or placeholder */}
            <AuthorImage author={author} />

            {/* Author name & num books overlay */}
            <div data-testid="textInline" style={show(!searching && !nameBelow)} className="absolute bottom-0 left-0 w-full py-1e bg-black/60 px-2e">
              <p className="text-center font-semibold truncate" style={{ fontSize: '0.75em' }}>
                {name}
              </p>
              <p className="text-center text-gray-200" style={{ fontSize: '0.65em' }}>
                {numBooks} {strings.LabelBooks}
              </p>
            </div>

            {/* Search icon btn */}
            <div data-testid="match" style={show(!searching && isHovering && userCanUpdate)} className="absolute top-0 left-0 p-2e cursor-pointer hover:text-white text-gray-200 transform hover:scale-125 duration-150" onClick={stop(() => void searchAuthor())}>
              <Tooltip html text={strings.ButtonQuickMatch} direction="bottom">
                <span className="material-symbols" style={{ fontSize: '1.125em' }}>
                  search
                </span>
              </Tooltip>
            </div>
            <div data-testid="edit" style={show(isHovering && !searching && userCanUpdate)} className="absolute top-0 right-0 p-2e cursor-pointer hover:text-white text-gray-200 transform hover:scale-125 duration-150" onClick={stop(() => onEdit?.(author))}>
              <Tooltip html text={strings.LabelEdit} direction="bottom">
                <span className="material-symbols" style={{ fontSize: '1.125em' }}>
                  edit
                </span>
              </Tooltip>
            </div>

            {/* Loading spinner */}
            <div data-testid="spinner" style={show(searching)} className="absolute top-0 left-0 z-10 w-full h-full bg-black/50 flex items-center justify-center">
              <LoadingSpinner size="" />
            </div>
          </div>
          <div data-testid="nameBelow" style={show(nameBelow)} className="w-full py-1e px-2e">
            <p className="text-center font-semibold truncate text-gray-200" style={{ fontSize: '0.75em' }}>
              {name}
            </p>
          </div>
        </div>
      </Link>
    </div>
  )
}
