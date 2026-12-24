const circle = 'M12,2A10,10 0 0,0 2,12A10,10 0 0,0 12,22A10,10 0 0,0 22,12A10,10 0 0,0 12,2Z'

/** Legacy `widgets/OnlineIndicator.vue`. */
export function OnlineIndicator({ value }: { value?: boolean }) {
  return (
    <div className="w-3 h-3">
      {value ? (
        <div className="w-full h-full text-sm mr-2 text-success animate-pulse">
          <svg viewBox="0 0 24 24">
            <path fill="currentColor" d={circle} />
          </svg>
        </div>
      ) : (
        <svg className="w-full h-full mr-2 text-white/20" viewBox="0 0 24 24">
          <path fill="currentColor" d={circle} />
        </svg>
      )}
    </div>
  )
}
