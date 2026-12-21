// The one permission Vector's own window may get: the microphone, for voice
// dictation in the composer (src/dictation). Everything else stays denied:
// the camera, screen capture, every other permission, workspace popouts,
// subframes and other pages. Browser panels have their own session and
// handler (src/panel-host.ts), which denies everything.
//
// No Electron import, so the rule can be unit tested.

export type MediaRequest = {
  // True when the request came from the main window's webContents.
  mainWindow: boolean
  // True when it came from that window's main frame.
  mainFrame: boolean
  // The URL of the requesting frame (details.requestingUrl).
  url: string | undefined
  permission: string
  // details.mediaTypes for a 'media' request.
  mediaTypes: readonly string[] | undefined
}

export function allowMicrophone(r: MediaRequest, appPage: string) {
  return (
    r.permission === 'media' &&
    r.mainWindow &&
    r.mainFrame &&
    r.url === appPage &&
    !!r.mediaTypes?.length &&
    r.mediaTypes.every((t) => t === 'audio')
  )
}
