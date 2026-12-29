// Connecting Vector to the self-care site, and how that connection is doing.
import { useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { when } from '../ui-base.js'
import { browser } from '../ui-dialogs.js'
import { ErrorNote } from '../ui-kit.js'
import { useAction } from '../learn/state.js'
import type { LifeData } from './state.js'
import type { LifeState } from './types.js'

export function LifeSetup({ life, state }: { life: LifeData; state: LifeState }) {
  const [site, setSite] = useState(state.site)
  const [key, setKey] = useState('')
  const { busy, error, run } = useAction()
  const { link, waiting } = state
  const unsent = `${waiting} ${waiting === 1 ? 'change that hasn’t' : 'changes that haven’t'} been sent`
  const connect = () =>
    run('connect', async () => {
      await life.act('lifeConnect', { site, key })
      setKey('')
      life.show('today')
    })
  const disconnect = () => {
    const lost = waiting ? ` You also lose ${unsent}.` : ''
    if (window.confirm(`Disconnect ${state.site}? This PC forgets the key and its copy of your plan.${lost}`))
      void run('disconnect', () => life.act('lifeDisconnect'))
  }
  return (
    <div className="life-setup">
      <h1>Setup</h1>
      {link !== 'none' && (
        <section aria-label="Connection">
          <dl>
            <dt>Site</dt>
            <dd>{state.site}</dd>
            <dt>Status</dt>
            <dd className={link === 'ok' && !state.error ? 'life-good' : 'life-warn'}>
              {link === 'refused' ? 'Needs a new key' : state.error ? 'Can’t update' : 'Connected'}
            </dd>
            <dt>Last updated</dt>
            <dd>{state.synced ? when(state.synced) : 'Never'}</dd>
            {waiting > 0 && (
              <>
                <dt>Waiting</dt>
                <dd>{unsent}</dd>
              </>
            )}
          </dl>
          {state.error && <ErrorNote>{state.error}</ErrorNote>}
          <div className="life-actions">
            <button
              className="secondary"
              disabled={!!busy}
              onClick={() => void run('check', () => life.act('lifeRefresh', { retry: true }))}
            >
              {busy === 'check' && <LoaderCircle className="loader" size={14} />}
              Check now
            </button>
            {!browser && (
              <button className="danger" disabled={!!busy} onClick={disconnect}>
                Disconnect…
              </button>
            )}
          </div>
        </section>
      )}
      {browser
        ? link !== 'ok' && <p>Connect your site from Vector on your PC. It then shows here too.</p>
        : link !== 'ok' && (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void connect()
              }}
            >
              <h2>{link === 'refused' ? 'Use a new key' : 'Connect your site'}</h2>
              <p>
                On your site, open <b>Today &gt; Setup &gt; Add a device</b>, choose <b>Vector</b>, and paste
                the key here. Vector stores it encrypted on this PC.
              </p>
              <label>
                Site address
                <input
                  value={site}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="https://"
                  onChange={(e) => setSite(e.target.value)}
                />
              </label>
              <label>
                Key
                <input
                  type="password"
                  value={key}
                  autoComplete="off"
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
              <div className="life-actions">
                <button className="primary" disabled={!site.trim() || !key.trim() || !!busy}>
                  {busy === 'connect' && <LoaderCircle className="loader" size={15} />}
                  Connect
                </button>
              </div>
            </form>
          )}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  )
}
