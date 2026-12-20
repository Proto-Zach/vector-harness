import { app, dialog, Menu, nativeImage, Tray } from 'electron'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { APP_NAME } from './brand.js'

type TrayCallbacks = {
  show: () => void
  quit: () => void
  pair: () => void
  revoke: () => void
  status: () => string
  isolated: boolean
  home: string
}

// Rasterize the two folds of the Vector paper plane. NativeImage on Windows
// uses premultiplied BGRA. Sample the edges at 4x for small taskbar icons.
function plane() {
  const width = 32
  const pixels = Buffer.alloc(width * width * 4)
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      let samples = 0
      for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
          const u = x + (i + 0.5) / 4
          const v = y + (j + 0.5) / 4
          const outside = v < 2 + ((30 - u) * 6.5) / 28 || u > 30 - ((v - 2) * 12) / 28
          if (outside) continue
          const top = v <= 8.5 + ((u - 2) * 9.5) / 12 && u + v < 31
          const bottom = u >= 14 + (v - 18) / 3 && u + v > 33
          if (top || bottom) samples++
        }
      }
      const offset = 4 * (y * width + x)
      const alpha = samples / 16
      pixels[offset] = Math.round(255 * alpha)
      pixels[offset + 1] = Math.round(167 * alpha)
      pixels[offset + 2] = Math.round(181 * alpha)
      pixels[offset + 3] = Math.round(255 * alpha)
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height: width })
}

export function createTray(callbacks: TrayCallbacks) {
  if (callbacks.isolated || process.platform !== 'win32') {
    return { destroy() {}, refresh() {} }
  }

  const tray = new Tray(plane())
  // Electron 45 quotes each argument. Pass the directory as one argument,
  // without a trailing slash or literal quotation marks.
  // The installed Vector.exe needs no app folder argument.
  const launch = {
    path: process.execPath,
    args: app.isPackaged ? ['--background'] : [path.resolve(callbacks.home), '--background'],
  }
  function loginItem() {
    // openAtLogin checks the AppUserModelID, but our entry is named Vector.
    // launchItems also reports whether Windows disabled it in Startup Apps.
    return app.getLoginItemSettings(launch).launchItems.find(
      (item) => item.scope === 'user' && item.name === APP_NAME,
    )
  }
  function setStartup(enabled: boolean) {
    try {
      app.setLoginItemSettings({ ...launch, name: APP_NAME, openAtLogin: enabled, enabled })
      if (Boolean(loginItem()?.enabled) !== enabled) throw Error('Windows did not save the setting.')
    } catch (error) {
      void dialog.showMessageBox({
        type: 'warning',
        message: 'Could not update Start with Windows',
        detail: String(error),
      })
    }
  }
  // Keep first launch distinct from a later user removing the startup item.
  // Record the first attempt beforehand so a failure cannot cause repeated
  // registration on each launch. Respect pre-existing disabled entries too.
  try {
    const marker = path.join(app.getPath('userData'), 'startup-initialized')
    writeFileSync(marker, '1', { flag: 'wx' })
    if (!loginItem()) setStartup(true)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      console.warn('Could not initialize Vector startup preference', error)
    }
  }

  function refresh() {
    if (!tray.isDestroyed()) tray.setToolTip((APP_NAME + ' · ' + callbacks.status()).slice(0, 127))
  }
  tray.on('click', callbacks.show)
  tray.on('right-click', () => {
    refresh()
    // Re-read both the live remote status and Windows settings on each open.
    const menu = Menu.buildFromTemplate([
      { label: 'Show ' + APP_NAME, click: callbacks.show },
      { type: 'separator' },
      { label: callbacks.status().replaceAll('&', '&&'), enabled: false },
      { label: 'Pair browser', click: callbacks.pair },
      {
        label: 'Disconnect all browsers',
        click: () => {
          callbacks.revoke()
          refresh()
        },
      },
      { type: 'separator' },
      {
        label: 'Start with Windows',
        type: 'checkbox',
        checked: Boolean(loginItem()?.enabled),
        click: (item) => setStartup(item.checked),
      },
      { label: 'Quit ' + APP_NAME, click: callbacks.quit },
    ])
    tray.popUpContextMenu(menu)
  })
  refresh()
  return {
    refresh,
    destroy() {
      if (!tray.isDestroyed()) tray.destroy()
    },
  }
}
