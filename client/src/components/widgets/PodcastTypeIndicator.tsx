import { Tooltip } from '../ui/Tooltip'

/** Legacy `widgets/PodcastTypeIndicator.vue`: an icon for bonus and trailer episodes (hard-coded English tooltips, like legacy). */
export function PodcastTypeIndicator({ type = 'full' }: { type?: string }) {
  return (
    <div>
      {type == 'bonus' && (
        <Tooltip text="Bonus" direction="top">
          <span className="material-symbols ml-1" style={{ fontSize: '0.8rem' }}>
            local_play
          </span>
        </Tooltip>
      )}
      {type == 'trailer' && (
        <Tooltip text="Trailer" direction="top">
          <span className="material-symbols ml-1" style={{ fontSize: '0.8rem' }}>
            local_movies
          </span>
        </Tooltip>
      )}
    </div>
  )
}
