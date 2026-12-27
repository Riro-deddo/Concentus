declare module 'virtual:publisher-icons' {
  const icons: Map<string, { name: string; src: string; mono: boolean }>
  export default icons
}

declare module 'virtual:launcher-icons' {
  export { default } from 'virtual:publisher-icons'
}
