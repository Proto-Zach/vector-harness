import type { Bridge, Live } from './shared.js'
import { APP_NAME } from './brand.js'
import { onSite, root } from './site.js'
import { mountSiteBar } from './SiteBar.js'
import './web-login.css'
import { browserSupportsWebAuthn, startRegistration, startAuthentication } from '@simplewebauthn/browser'

// Keep the session cookie in the browser's cookie jar. Neither pairing codes
// nor application data belong in URLs or persistent browser storage.
const sameOrigin: RequestInit = {
  credentials: 'same-origin',
  mode: 'same-origin',
  redirect: 'error',
  cache: 'no-store',
}
async function signedIn() {
  const res = await fetch(root + '/session', { ...sameOrigin, signal: AbortSignal.timeout(8000) })
  if (res.status === 401 || res.status === 403) return false
  if (!res.ok) throw Error('Could not check this browser session.')
  return (await res.json()).ok === true
}

function post(path: string, body: unknown, signal?: AbortSignal) {
  return fetch(root + path, {
    ...sameOrigin,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Vector': '1' },
    body: JSON.stringify(body),
    signal,
  })
}

async function passkeyRequest(path: string, body: unknown = {}) {
  const res = await post('/passkey/' + path, body)
  const result = await res.json()
  if (!res.ok) throw Error(result.error || 'Passkey request failed.')
  return result
}

function pairBrowser() {
  const root = document.getElementById('root')!
  root.innerHTML =
    '<main class="web-pair"><form class="web-pair-card" autocomplete="off">' +
    '<div class="web-pair-brand"><svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="M2 8.5 30 2 18 30l-4-12L2 8.5Z"/><path stroke="#202020" stroke-width="2" d="m13 19 16-16"/></svg><span></span></div>' +
    '<h1>Pair this browser</h1>' +
    '<p>On your desktop, choose <strong>Pair browser</strong>. Enter the eight-digit code here before it expires.</p>' +
    '<label for="web-code">Pairing code</label>' +
    '<input id="web-code" type="text" inputmode="numeric" autocomplete="one-time-code" spellcheck="false" placeholder="00000000" dir="ltr" aria-describedby="web-code-error" required>' +
    '<div id="web-code-error" role="alert"></div>' +
    '<button type="submit" disabled>Connect to desktop</button>' +
    (browserSupportsWebAuthn() && location.protocol === 'https:'
      ? '<button type="button">Sign in with a passkey</button>'
      : '') +
    '<footer>Only pair devices you trust. This browser stays signed in for a year, renewed with use. For a backup, choose Connections → Add passkey within ten minutes of pairing.</footer></form></main>'
  root.querySelector('span')!.textContent = APP_NAME
  const form = root.querySelector('form')!
  const code = root.querySelector('input')!
  const submit = root.querySelector<HTMLButtonElement>('button[type=submit]')!
  const passkey = root.querySelector<HTMLButtonElement>('button[type=button]')
  const error = root.querySelector<HTMLElement>('#web-code-error')!
  if (!passkey) code.focus()
  code.oninput = () => {
    error.textContent = ''
    code.value = code.value.replace(/\D/g, '').slice(0, 8)
    submit.disabled = code.value.length !== 8
  }
  return new Promise<void>((resolve) => {
    if (passkey)
      passkey.onclick = async () => {
        error.textContent = ''
        passkey.disabled = submit.disabled = code.disabled = true
        try {
          const { id, options } = await passkeyRequest('signin/options')
          const response = await startAuthentication({ optionsJSON: options })
          await passkeyRequest('signin', { id, response })
          if (!(await signedIn())) throw Error('Allow cookies to sign in.')
          root.replaceChildren()
          resolve()
        } catch (e: any) {
          error.textContent = e.name === 'NotAllowedError' ? 'Passkey sign-in cancelled.' : e.message
          passkey.disabled = code.disabled = false
          submit.disabled = code.value.length !== 8
        }
      }
    form.onsubmit = async (ev) => {
      ev.preventDefault()
      if (submit.disabled || !/^\d{8}$/.test(code.value)) return
      submit.disabled = code.disabled = true
      if (passkey) passkey.disabled = true
      submit.textContent = 'Connecting…'
      error.textContent = ''
      try {
        const res = await post('/pair', { code: code.value })
        if (res.ok && (await signedIn())) {
          code.value = ''
          root.replaceChildren()
          resolve()
          return
        }
        error.textContent =
          res.status === 429
            ? 'Too many attempts. Wait a moment and request a new code.'
            : res.ok
              ? 'Allow cookies for this site and request a new code.'
              : (await res.json().catch(() => null))?.error ||
                'The desktop rejected this request (' + res.status + ').'
        code.value = ''
      } catch {
        error.textContent = 'Desktop unavailable. Keep Vector open and check your connection.'
      }
      code.disabled = false
      if (passkey) passkey.disabled = false
      submit.disabled = code.value.length !== 8
      submit.textContent = 'Connect to desktop'
      code.focus()
    }
  })
}

function attachImage() {
  return new Promise<string | undefined>((resolve, reject) => {
    const fileInput = document.createElement('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/png,image/jpeg'
    fileInput.oncancel = () => resolve(undefined)
    fileInput.onchange = () => {
      const file = fileInput.files?.[0]
      if (!file) return resolve(undefined)
      if (!['image/jpeg', 'image/png'].includes(file.type) || !file.size || file.size > 6_000_000)
        return reject(Error('Choose a JPEG or PNG image up to 6 MB.'))
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(Error('Could not read this image.'))
      reader.onabort = () => resolve(undefined)
      reader.readAsDataURL(file)
    }
    fileInput.click()
  })
}

export async function connectBrowser(): Promise<void> {
  if (onSite) mountSiteBar()
  let signed = await signedIn().catch(() => null)
  while (signed === null) {
    document.getElementById('root')!.innerHTML =
      '<main class="web-pair"><div class="web-pair-card" role="status">Reconnecting to Vector…<p>' +
      (onSite
        ? 'Check that your PC is awake and Vector is open there. The rest of the menu works without it.'
        : 'Check that your PC is awake and both devices are connected to Tailscale.') +
      '</p></div></main>'
    await new Promise((resolve) => setTimeout(resolve, 3000))
    signed = await signedIn().catch(() => null)
  }
  if (!signed) await pairBrowser()
  const listeners = new Set<(event: Live | null) => void>()
  let events: EventSource | undefined
  let retry: number | undefined
  let expired = false
  const banner = document.createElement('div')
  banner.className = 'web-connection'
  banner.setAttribute('role', 'status')
  banner.textContent = 'Reconnecting to Vector desktop…'
  const endSession = () => {
    if (expired) return
    expired = true
    events?.close()
    clearTimeout(retry)
    listeners.clear()
    document.body.replaceChildren()
    location.reload()
  }
  const publish = (event: Live | null) => listeners.forEach((fn) => fn(event))
  const openEvents = () => {
    if (expired || events || !listeners.size) return
    const source = (events = new EventSource(root + '/events'))
    source.onmessage = (event) => {
      if (source !== events) return
      try {
        publish(JSON.parse(event.data))
      } catch {
        publish(null)
      }
    }
    source.onopen = () => {
      if (source !== events) return
      banner.remove()
      publish(null)
    }
    // EventSource cannot distinguish an expired cookie from network loss.
    // Check first, retry only the stream, and never repeat a command.
    source.onerror = async () => {
      if (source !== events) return
      source.close()
      events = undefined
      document.body.append(banner)
      if ((await signedIn().catch(() => null)) === false) return endSession()
      if (!expired && listeners.size) retry = window.setTimeout(openEvents, 2400)
    }
  }
  const bridge: Bridge = {
    subscribe(fn) {
      listeners.add(fn)
      openEvents()
      return () => {
        listeners.delete(fn)
        if (!listeners.size) {
          events?.close()
          events = undefined
          clearTimeout(retry)
          banner.remove()
        }
      }
    },
    async call(op, data = {}) {
      if (expired) throw Error('Browser session ended.')
      if (op === 'addPasskey') {
        const optionsJSON = await passkeyRequest('register/options')
        const response = await startRegistration({ optionsJSON })
        await passkeyRequest('register', { response })
        return
      }
      if (op === 'attach') return attachImage()
      if (op === 'model' && data.model !== 'demo') {
        if (
          !window.confirm(
            'Continue with this model? Future replies can include your conversation, project instructions and memory.',
          )
        )
          throw Error('Model switch cancelled.')
        data.confirmed = true
      }
      if (op === 'terminal' && data.remember) {
        if (
          !window.confirm(
            'Allow project agents to run this exact command as your account without asking? Scripts can change.\n\n' +
              (data.host || 'Local PowerShell') +
              '\n' +
              data.cmd,
          )
        )
          return 'Cancelled.'
        data.confirmed = true
      }
      if (op === 'guide') {
        window.open(root + '/guide', '_blank', 'noopener,noreferrer')
        return
      }
      const logout = op === 'logout'
      // A view read is safe to repeat, so a request stuck on a dropped tailnet
      // path is abandoned and retried instead of freezing the screen.
      const signal = op === 'view' ? AbortSignal.timeout(30000) : undefined
      const res = await post(logout ? '/logout' : '/rpc', logout ? {} : { op, data }, signal).catch(() => {
        throw Error('Connection to Vector lost. Check the desktop before retrying this action.')
      })
      if (res.status === 401 || (logout && res.ok)) return endSession()
      if (res.status === 403 && (await signedIn().catch(() => null)) === false) return endSession()
      const response = await res.json().catch(() => null)
      if (!res.ok || !response || response.error)
        throw Error(response?.error || 'Desktop request failed (' + res.status + ').')
      return response.result
    },
  }
  window.room = bridge
  // Mobile browsers can freeze a stream when the phone locks or switches networks.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || expired || !listeners.size) return
    events?.close()
    events = undefined
    clearTimeout(retry)
    openEvents()
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted)
      void signedIn()
        .then((ok) => (ok ? publish(null) : endSession()))
        .catch(() => {})
  })
}
