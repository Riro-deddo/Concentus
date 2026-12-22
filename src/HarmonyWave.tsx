import { memo, useLayoutEffect, useRef } from 'react'

// Move each crest together with its two horizontal handles so the strands stay smooth.
// At phase zero these are the original, still curves.
function curve(t: number, phase: number) {
  const mix = (a: number, b: number) => a + (b - a) * t
  const drift = Math.sin(phase)
  const swell = (1 - Math.cos(phase)) / 2
  const ripple = Math.sin(phase - t * Math.PI) + Math.sin(t * Math.PI)
  const left = mix(92, 34) + 10 * ripple + 4 * drift
  const center = mix(4, 116) + mix(23, -18) * swell + 3 * drift
  const right = mix(109, 21) - 9 * ripple + 10 * drift
  const tail = mix(49, 75) + 8 * Math.sin(2 * phase) + mix(-8, 6) * swell
  const shift = 19 * drift + mix(-9, 9) * swell
  const shoulder = 10 * Math.sin(2 * Math.PI * t)

  const points = [
    [35, 50, 48, 61, 67, 61],
    [93, 61, 109, left, 145, left],
    [mix(200, 209), left, mix(215, 245) + shift, center, mix(259, 299) + shift, center],
    [mix(308, 347) + shoulder + shift, center, mix(341, 347), right, mix(401, 400), right],
    [mix(444, 450), right, mix(441, 471), tail, mix(489, 512), tail],
    [mix(521, 540), tail, mix(546, 560), mix(81, 51), 604, 50],
  ]
  return 'M0 55' + points.map((p) => 'C' + p.map((n) => +n.toFixed(1)).join(' ')).join('')
}

// The SVG clock interpolates the loop without a React update on every frame or keystroke.
const strands = Array.from({ length: 21 }, (_, i) => {
  const t = i / 20
  const frames = Array.from({ length: 16 }, (_, j) => curve(t, (j * Math.PI) / 8))
  const stroke = `hsl(${Math.round(229 - 26 * t)}, 100%, ${Math.round(54 + 18 * t)}%)`
  return (
    <path key={i} d={frames[0]} stroke={stroke}>
      <animate attributeName="d" dur="8s" values={[...frames, frames[0]].join(';')} repeatCount="indefinite" />
    </path>
  )
})

export const HarmonyWave = memo(function HarmonyWave() {
  const ref = useRef<SVGSVGElement>(null)

  useLayoutEffect(() => {
    const svg = ref.current!
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    let visible = false
    function sync() {
      if (reduced.matches || document.hidden || !visible) {
        svg.pauseAnimations()
        if (reduced.matches) svg.setCurrentTime(0)
      } else {
        svg.unpauseAnimations()
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      sync()
    })
    sync()
    observer.observe(svg)
    reduced.addEventListener('change', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      observer.disconnect()
      reduced.removeEventListener('change', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  return (
    <svg ref={ref} className="harmony-wave" viewBox="0 0 604 122" aria-hidden="true" fill="none">
      <defs>
        <linearGradient id="wave-intensity">
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".16" stopColor="white" stopOpacity=".42" />
          <stop offset=".43" stopColor="white" />
          <stop offset=".65" stopColor="white" stopOpacity=".92" />
          <stop offset=".86" stopColor="white" stopOpacity=".44" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="wave-envelope">
          <rect width="604" height="122" fill="url(#wave-intensity)" />
        </mask>
      </defs>
      <g mask="url(#wave-envelope)">{strands}</g>
    </svg>
  )
})
