import { useId } from 'react'

// Both outer voices use the same curve, rotated by half a turn.
const outer =
  'M1.2 36.8C9.4 30.1 2.7 8.2 18.5 8.2Q22 8.2 25.2 11.3C17.4 17.9 23.8 42.7 8.8 42.7Q3.5 42.7 1.2 36.8Z'
const middle =
  'M16.2 49.5C26.7 42.6 20.4 8.3 36.2 8.3C41.8 8.3 45.2 10.1 47.8 14.5C37.3 21.4 43.6 55.7 27.8 55.7C22.2 55.7 18.8 53.9 16.2 49.5Z'
const voices = [
  ['high', '#2CB4FD', '#1356F9'],
  ['mid', '#5358FD', '#1F2FE4'],
  ['low', '#CA50F5', '#504BFF'],
]

export function Chorus() {
  // The sidebar and the update dialog can be on screen at the same time.
  const id = useId()
  return (
    <svg className="chorus" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <defs>
        {voices.map(([name, start, end]) => (
          <linearGradient
            key={name}
            id={id + name}
            className={name}
            gradientUnits="userSpaceOnUse"
            x1="8"
            y1="10"
            x2="20"
            y2="43"
          >
            <stop offset="0" stopColor={start} />
            <stop offset="1" stopColor={end} />
          </linearGradient>
        ))}
      </defs>
      <path d={outer} fill={`url(#${id}high)`} />
      <path className="mid" d={middle} fill={`url(#${id}mid)`} />
      <g transform="rotate(180 32 32)">
        <path className="low" d={outer} fill={`url(#${id}low)`} />
      </g>
    </svg>
  )
}
