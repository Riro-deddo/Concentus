// Draw a family of curves between two envelopes. Keep it static while a user types.
const strands = Array.from({ length: 21 }, (_, i) => {
  const t = i / 20
  const mix = (from: number, to: number) => +(from + (to - from) * t).toFixed(1)
  // The high and low notes meet at slightly different phases.
  const shoulder = 10 * Math.sin(2 * Math.PI * t)
  const d = [
    'M0 55',
    'C35 50 48 61 67 61',
    `C93 61 109 ${mix(92, 34)} 145 ${mix(92, 34)}`,
    `C${mix(200, 209)} ${mix(92, 34)} ${mix(215, 245)} ${mix(4, 116)} ${mix(259, 299)} ${mix(4, 116)}`,
    `C${mix(308, 347) + shoulder} ${mix(4, 116)} ${mix(341, 347)} ${mix(109, 21)} ${mix(401, 400)} ${mix(109, 21)}`,
    `C${mix(444, 450)} ${mix(109, 21)} ${mix(441, 471)} ${mix(49, 75)} ${mix(489, 512)} ${mix(49, 75)}`,
    `C${mix(521, 540)} ${mix(49, 75)} ${mix(546, 560)} ${mix(81, 51)} 604 50`,
  ].join(' ')
  return <path key={i} d={d} stroke={`hsl(${Math.round(229 - 26 * t)}, 100%, ${Math.round(54 + 18 * t)}%)`} />
})

const ornament = (
  <svg className="harmony-wave" viewBox="0 0 604 122" aria-hidden="true" fill="none">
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

export function HarmonyWave() {
  return ornament
}
