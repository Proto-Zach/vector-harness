// Connecting Vector to the self-care site, and how that connection is doing.
import { useEffect, useRef, useState } from 'react'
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
  const { link, waiting, pairing } = state
  const [byKey, setByKey] = useState(false)
  // Once allowed, there is a day to show.
  const asked = useRef(false)
  useEffect(() => {
    if (pairing?.code) asked.current = true
    else if (asked.current && !pairing) {
      asked.current = false
      if (link === 'ok') life.show('today')
    }
  })
  const unsent = `${waiting} ${waiting === 1 ? 'change that hasn’t' : 'changes that haven’t'} been sent`
  const connect = () =>
    run('connect', async () => {
      if (!byKey) return void (await life.act('lifePair', { site }))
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
        : link !== 'ok' &&
          (pairing?.code ? (
            <section aria-label="Waiting for your site">
              <h2>Allow this PC on your site</h2>
              <p>
                Open <b>Today &gt; Setup</b> on {pairing.site}, on your phone or here. Check that it shows
                this code and press <b>Allow</b>. Vector connects by itself.
              </p>
              <p className="life-code">{pairing.code}</p>
              <div className="life-actions">
                <button
                  className="secondary"
                  disabled={!!busy}
                  onClick={() => void run('cancel', () => life.act('lifePairCancel'))}
                >
                  Cancel
                </button>
              </div>
            </section>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void connect()
              }}
            >
              <h2>{link === 'refused' ? 'Connect again' : 'Connect your site'}</h2>
              <p>
                {byKey ? (
                  <>
                    On your site, open <b>Today &gt; Setup &gt; Devices</b>, add <b>Vector</b>, and paste the
                    key here. Vector stores it encrypted on this PC.
                  </>
                ) : (
                  'Vector asks your site, and you allow it there with one tap.'
                )}
              </p>
              {pairing?.ended && !byKey && <ErrorNote>{pairing.ended}</ErrorNote>}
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
              {byKey && (
                <label>
                  Key
                  <input
                    type="password"
                    value={key}
                    autoComplete="off"
                    onChange={(e) => setKey(e.target.value)}
                  />
                </label>
              )}
              <div className="life-actions">
                <button className="primary" disabled={!site.trim() || (byKey && !key.trim()) || !!busy}>
                  {busy === 'connect' && <LoaderCircle className="loader" size={15} />}
                  Connect
                </button>
                <button type="button" className="secondary" onClick={() => setByKey(!byKey)}>
                  {byKey ? 'Connect without a key' : 'Use a key instead'}
                </button>
              </div>
            </form>
          ))}
      {error && <ErrorNote>{error}</ErrorNote>}
    </div>
  )
}
