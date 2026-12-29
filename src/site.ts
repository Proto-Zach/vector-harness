// Whether this page came through the self-care site (door.ts), which puts
// Vector's own requests under this path. Empty in the app and on the PC's address.
export const root =
  globalThis.document?.querySelector<HTMLMetaElement>('meta[name=vector-root]')?.content ?? ''
export const onSite = !!root
