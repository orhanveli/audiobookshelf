import { useEffect, useState } from 'react'

export interface WindowSize {
  width: number
  height: number
  isMobile: boolean
  isMobileLandscape: boolean
  isMobilePortrait: boolean
}

/** Legacy `globals/updateWindowSize`: mobile when width or height is under 640. */
function measure(): WindowSize {
  const width = window.innerWidth
  const height = window.innerHeight
  const isMobile = width < 640 || height < 640
  return { width, height, isMobile, isMobileLandscape: isMobile && height < width, isMobilePortrait: isMobile && height >= width }
}

export function useWindowSize(): WindowSize {
  const [size, setSize] = useState(measure)
  useEffect(() => {
    const onResize = () => setSize(measure())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return size
}
