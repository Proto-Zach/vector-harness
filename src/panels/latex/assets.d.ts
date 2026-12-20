// Vite turns "?url" imports into the bundled file's URL.
declare module '*?url' {
  const url: string
  export default url
}
