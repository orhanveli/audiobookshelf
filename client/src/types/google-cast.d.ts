import type { DetailedHTMLProps, HTMLAttributes } from 'react'

// The Cast SDK's launcher button (legacy Appbar.vue `<google-cast-launcher>`); Task 9 loads the SDK that defines it.
declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'google-cast-launcher': DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement>
    }
  }
}
