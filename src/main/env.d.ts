// Vite's ?raw imports: the file's text as a string (used for the reference stylesheet of the custom design).
declare module '*?raw' {
  const content: string
  export default content
}
