import { desktop } from './panels/context.js'
import { YourReports } from './FeedbackUI.js'
import { useState, useEffect } from 'react'
import { Usage } from './UsagePanel.js'
import { ImportProjects } from './ImportProjects.js'
import {
  ArrowLeft,
  Import,
  BookOpen,
  Check,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  History,
  Lightbulb,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  LogOut,
} from 'lucide-react'
import {
  call,
  errorText,
  IconBtn,
  ModalBox,
  type Modal,
  ModelIcon,
  ModelSelect,
  ProjectIcon,
  useRoom,
} from './ui-base.js'
import { modeLabels, modes, type Project } from './shared.js'
import { reviewPolicies, reviewPolicy, tier, type ReviewPolicy } from './team-models.js'
import { ModulesManager } from './ModulesUI.js'

export const browser = !desktop
// The desktop app opens the guide in a browser panel when a project is open
// (the workspace registers the opener); otherwise in the default browser.
let guidePanel: (() => void) | undefined
export function onGuide(open: (() => void) | undefined) {
  guidePanel = open
}
export function showGuide() {
  if (browser) window.open('/guide', '_blank', 'noopener,noreferrer')
  else if (guidePanel) guidePanel()
  else void call('guide')
}

export function ContextView() {
  const { v, p, dialog } = useRoom()
  const [files, setFiles] = useState<{ name: string; dir: boolean; path: string }[]>([]),
    [folder, setFolder] = useState(''),
    [query, setQuery] = useState(''),
    [err, setErr] = useState(''),
    [rev, refresh] = useState(0)
  useEffect(() => {
    let ignore = false
    setErr('')
    setFiles([])
    call('list', { project: p.id, folder })
      .then((x) => {
        if (!ignore) setFiles(x)
      })
      .catch((e) => {
        if (!ignore) setErr(errorText(e))
      })
    return () => {
      ignore = true
    }
  }, [folder, p.id, rev, p.artifacts.join('|')])
  const rows = files.filter((f) => f.name.toLowerCase().includes(query.toLowerCase()))
  function nav(s: string) {
    setFolder(s)
    setQuery('')
  }
  return (
    <div className="y-scroll">
      <section className="view-inner">
        <div className="flex">
          <h2 className="grow">Context</h2>
          {!browser && (
            <IconBtn title="Show project folder" onClick={() => call('reveal', { project: p.id })}>
              <FolderOpen size={17} />
            </IconBtn>
          )}
          <button className="secondary" onClick={() => dialog('addFile', folder)}>
            <Plus size={16} />
            New file
          </button>
        </div>
        {(['instructions', 'memory'] as const).map((k) => (
          <button key={k} className="memory-card" onClick={() => dialog('notes', k)}>
            <span className="flex">
              {k === 'memory' ? <Lightbulb size={16} /> : <BookOpen size={16} />}
              {k === 'memory' ? 'Project memory' : 'Instructions'}
            </span>
            <span className="cut">{p[k] || 'Add ' + k + ' shared across all threads'}</span>
          </button>
        ))}
        <button className="memory-card" onClick={() => dialog('notes', 'general')}>
          <span className="flex">
            <BookOpen size={16} />
            General instructions
          </span>
          <span className="cut">{v.general || 'Add instructions shared across every project'}</span>
        </button>
        <div className="flex" style={{ marginTop: 22 }}>
          <IconBtn
            title="Parent folder"
            disabled={!folder}
            onClick={() => nav(folder.split('/').slice(0, -1).join('/'))}
          >
            <ArrowLeft size={16} />
          </IconBtn>
          <span className="grow cut" title={folder || p.root}>
            {folder || p.name}
          </span>
          <IconBtn title="Refresh folder" onClick={() => refresh((x) => x + 1)}>
            <RefreshCw size={15} />
          </IconBtn>
        </div>
        <input
          aria-label="Search folder"
          style={{ width: '100%', margin: '9px 0' }}
          placeholder="Search this folder"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {err && <div>{err}</div>}
        {!rows.length && !err && (
          <p className="dim">{query ? 'No matches' : 'This folder has no visible files.'}</p>
        )}
        {rows.map((f) => (
          <button
            className="threadrow flex"
            key={f.path}
            onClick={() => (f.dir ? nav(f.path) : dialog('editor', f.path))}
          >
            {f.dir ? <Folder size={17} color="#94baf6" /> : <FileText size={17} color="#bbb" />}
            <span className="cut grow">{f.name}</span>
            {f.dir && <ChevronRight size={14} />}
          </button>
        ))}
      </section>
    </div>
  )
}
function Editor({ file }: { file: string }) {
  const { p, notice, dialog } = useRoom()
  const [value, set] = useState(''),
    [old, setOld] = useState(''),
    [hash, setHash] = useState(''),
    [history, setHistory] = useState<{ id: string; at: number }[]>([]),
    [err, setErr] = useState('')
  useEffect(() => {
    const params = { project: p.id, file }
    Promise.all([call('read', params), call('history', params)])
      .then(([r, h]) => {
        set(r.text)
        setOld(r.text)
        setHash(r.hash)
        setHistory(h)
      })
      .catch((e) => setErr(errorText(e)))
  }, [p.id, file])
  const save = async () => {
    await call('write', { project: p.id, file, text: value, hash })
    dialog('')
    notice('Saved ' + file)
  }
  return (
    <ModalBox title="Project file" wide dirty={value !== old}>
      <div className="desc">{file}</div>
      {err ? (
        <div>{err}</div>
      ) : (
        <>
          {history.length > 0 && (
            <label className="flex">
              <History size={16} />
              History
              <select
                className="grow"
                defaultValue=""
                onChange={async (e) =>
                  set(
                    e.target.value ? await call('version', { project: p.id, file, id: e.target.value }) : old,
                  )
                }
              >
                <option value="">Current file</option>
                {history.map((h) => (
                  <option key={h.id} value={h.id}>
                    {new Date(h.at).toLocaleString()}
                  </option>
                ))}
              </select>
            </label>
          )}
          <textarea
            className="edit"
            aria-label="File contents"
            value={value}
            onChange={(e) => set(e.target.value)}
            spellCheck={false}
          />
          <div className="actions">
            <button className="primary" disabled={!hash || (old === value && hash !== 'new')} onClick={save}>
              Save file
            </button>
          </div>
        </>
      )}
    </ModalBox>
  )
}

export function Dialogs({ modal, id }: { modal: Modal; id: string }) {
  const { v, p, dialog, select, go, notice } = useRoom()
  const [name, setName] = useState(
    modal === 'settings'
      ? p.name
      : modal === 'notes'
        ? id === 'general'
          ? v.general || ''
          : id === 'memory'
            ? p.memory
            : p.instructions
        : '',
  )
  const coordinator = p?.threads[0]
  const [model, setModel] = useState(id === 'demo' ? 'demo' : coordinator?.model || 'codex')
  const [auto, setAuto] = useState(id === 'demo' || !!p?.auto),
    [team, setTeam] = useState(p?.team || []),
    [review, setReview] = useState<ReviewPolicy>(p ? reviewPolicy(p) : 'risky')
  const [pin, setPin] = useState(p?.pinned),
    [trust, setTrust] = useState(p?.trusted)
  const close = () => dialog('')
  const save = async (patch: Partial<Project>) => {
    await call('settings', { project: p.id, patch })
    close()
  }
  const q = name.trim().toLowerCase()
  if (!modal) return null
  if (modal === 'import' && !browser) return <ImportProjects />
  if (modal === 'editor') return <Editor file={id} />
  if (modal === 'feedback')
    return (
      <ModalBox title="Your reports" wide>
        <YourReports focus={Number(id) || undefined} />
      </ModalBox>
    )
  if (modal === 'modules')
    return (
      <ModalBox title="Modules" wide>
        <ModulesManager readOnly={browser} />
      </ModalBox>
    )
  if (modal === 'create' && browser)
    return (
      <ModalBox title="New project">
        <p className="desc">
          Open Vector on your PC and choose New project to connect a folder. You can then work on the project
          here.
        </p>
        <button className="primary" onClick={() => dialog('projects')}>
          View projects
        </button>
      </ModalBox>
    )
  if (modal === 'create')
    return (
      <ModalBox title="New project">
        <p className="desc">
          Choose a folder for your files. Project instructions, memory, and chats stay in the app on this PC.
        </p>
        <label className="field">
          Project name
          <input
            autoFocus
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            placeholder="Project name (defaults to folder name)"
          />
        </label>
        <button
          className="primary"
          onClick={async () => {
            if (await call('choose', { name: name.trim() })) {
              go('Threads')
              close()
            }
          }}
        >
          <FolderOpen size={17} />
          Choose folder
        </button>
        <button className="secondary" onClick={() => dialog('import')}>
          <Import size={16} />
          Import from Claude or Codex
        </button>
      </ModalBox>
    )
  if (modal === 'approval')
    return (
      <ModalBox title="Waiting on you" wide>
        {!v.approvals.some((a) => !id || a.id === id) && <p>All requests resolved.</p>}
        {v.approvals
          .filter((a) => !id || a.id === id)
          .map((a) => (
            <div className="boxed" key={a.id}>
              <small>
                {v.projects.find((s) => s.id === a.project)?.name} ·{' '}
                {p?.threads.find((t) => t.id === a.thread)?.title || 'Agent request'}
              </small>
              <h3>{a.title}</h3>
              <pre className="mono">{a.detail}</pre>
              <div className="actions">
                {['deny', ...(a.save ? ['save'] : []), 'allow'].map((decision) => (
                  <button
                    style={{ whiteSpace: 'normal' }}
                    key={decision}
                    className={decision === 'allow' ? 'primary' : 'secondary'}
                    onClick={async () => {
                      await call('approve', { id: a.id, decision })
                      if (id || v.approvals.length === 1) close()
                    }}
                  >
                    {decision === 'deny' ? 'Deny' : decision === 'save' ? a.save : 'Allow once'}
                  </button>
                ))}
              </div>
            </div>
          ))}
      </ModalBox>
    )
  if (modal === 'connections')
    return (
      <ModalBox title="Connections">
        {browser && location.protocol === 'https:' && (
          <div className="boxed">
            <b>Remote sign-in</b>
            <p className="desc">
              Add a passkey within ten minutes of pairing to get back in if this browser loses its cookies.
              Signing out keeps your passkey.
            </p>
            {window.PublicKeyCredential && (
              <button
                className="secondary"
                style={{ marginTop: 10 }}
                onClick={async () => {
                  try {
                    await call('addPasskey')
                    notice('Passkey added. You can now sign in away from home.')
                  } catch (e) {
                    notice(errorText(e))
                  }
                }}
              >
                Add passkey
              </button>
            )}
          </div>
        )}
        {!Object.keys(v.status).length && <p className="desc">Checking providers…</p>}
        {Object.entries(v.status).map(([k, status]) => (
          <div key={k} className="boxed">
            <b>
              {({ claude: 'Claude Code', codex: 'Codex', ollama: 'Ollama' } as Record<string, string>)[k] ||
                k}
            </b>
            <p className="desc">{status}</p>
            {(k === 'codex' || k === 'claude') && <Usage provider={k} />}
            {!browser && k === 'claude' && !/^Claude signed in/i.test(status) && (
              <button
                className="secondary"
                style={{ marginTop: 10 }}
                onClick={async () => {
                  await call('loginClaude')
                  notice('Once signed in, refresh connections.')
                }}
              >
                Sign in with Claude
              </button>
            )}
          </div>
        ))}
        {browser ? (
          <button className="secondary" onClick={() => call('logout')}>
            <LogOut size={16} />
            Sign out
          </button>
        ) : (
          <button className="secondary" onClick={() => call('pair')}>
            <Smartphone size={16} />
            Pair browser
          </button>
        )}
        <div className="actions">
          <button className="secondary" onClick={showGuide}>
            Setup guide
          </button>
          <button
            className="primary"
            onClick={async () => {
              await call('refresh')
              notice('Connections refreshed')
            }}
          >
            <RefreshCw size={15} />
            Refresh
          </button>
        </div>
      </ModalBox>
    )
  if (modal === 'search' || modal === 'projects' || modal === 'library')
    return (
      <ModalBox title={modal === 'search' ? 'Search' : modal === 'library' ? 'Your library' : 'Projects'}>
        {!browser && modal === 'projects' && (
          <button className="secondary" onClick={() => dialog('import')}>
            <Import size={16} />
            Import from Claude or Codex
          </button>
        )}
        <input
          autoFocus
          placeholder={
            modal === 'library' ? 'Find project artifacts' : 'Find projects or current conversations'
          }
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="y-scroll">
          {modal !== 'library' &&
            v.projects
              .filter((s) => (s.name + ' ' + s.root).toLowerCase().includes(q))
              .map((s) => (
                <button
                  className="choice"
                  key={s.id}
                  onClick={() => {
                    select(s.id)
                    close()
                  }}
                >
                  <ProjectIcon id={s.id} />
                  <span className="grow cut">
                    {s.name}
                    <small>{s.root}</small>
                  </span>
                </button>
              ))}
          {modal === 'search' &&
            p?.threads
              .filter(
                (t) =>
                  t.title.toLowerCase().includes(q) ||
                  t.messages.some((m) => m.text.toLowerCase().includes(q)),
              )
              .map((t) => (
                <button
                  className="choice"
                  key={t.id}
                  onClick={() => {
                    go('Threads', t.id)
                    close()
                  }}
                >
                  <Search size={15} />
                  <span className="grow cut">
                    {t.title}
                    <small>{p.name}</small>
                  </span>
                </button>
              ))}
          {modal === 'library' && (
            <>
              <div className="desc">
                {p?.artifacts.length
                  ? 'Files created or edited in ' + p.name
                  : 'No artifacts in this project yet.'}
              </div>
              {p?.artifacts
                .filter((f) => f.toLowerCase().includes(q))
                .map((f) => (
                  <button className="choice" key={f} onClick={() => dialog('editor', f)}>
                    <FileText size={15} />
                    <span className="cut">{f}</span>
                  </button>
                ))}
            </>
          )}
        </div>
        {modal === 'projects' &&
          (browser ? (
            <p className="desc">Create new projects in Vector on your PC.</p>
          ) : (
            <button className="primary" onClick={() => dialog('create')}>
              <Plus size={16} />
              New project
            </button>
          ))}
      </ModalBox>
    )
  if (!p) return null
  if (modal === 'settings')
    return (
      <ModalBox title="Project settings">
        <label className="field">
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {!browser && (
          <button
            className="secondary"
            style={{ justifyContent: 'start' }}
            onClick={() => call('reveal', { project: p.id })}
          >
            <FolderOpen size={16} />
            <span className="cut">{p.root}</span>
          </button>
        )}
        <label className="checkline">
          <input type="checkbox" checked={pin} onChange={(e) => setPin(e.target.checked)} />
          Pin project to sidebar
        </label>
        <label className="checkline">
          <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
          <span>
            Trust project folder
            <small style={{ display: 'block' }}>
              Allow project reads and Auto edits. Plan stays read-only. Manual still asks before edits.
              Turning off trust clears chat folder grants and Full Access.
            </small>
          </span>
        </label>
        <label className="field">
          Default for new chats in all projects
          <select
            value={v.defaultMode || 'auto'}
            onChange={(e) => void call('defaultMode', { mode: e.target.value })}
          >
            {modes
              .filter((mode) => mode !== 'full')
              .map((mode) => (
                <option key={mode} value={mode}>
                  {modeLabels[mode]}
                </option>
              ))}
          </select>
          <small className="dim">
            Applies immediately to future chats. Workers inherit from their coordinator. Confirm Full Access
            per chat.
          </small>
        </label>
        <div className="actions">
          <button
            className="primary"
            disabled={!q}
            onClick={() => save({ name: name.trim(), pinned: pin, trusted: trust })}
          >
            Save settings
          </button>
        </div>
      </ModalBox>
    )
  if (modal === 'newThread')
    return (
      <ModalBox title="New thread">
        <input placeholder="Thread name" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
        <ModelSelect value={model} onChange={setModel} />
        <button
          className="primary"
          onClick={async () => {
            const next = await call('newThread', { project: p.id, title: name.trim() || undefined, model })
            go('Threads', next)
            close()
          }}
        >
          Create thread
        </button>
      </ModalBox>
    )
  if (modal === 'models')
    return (
      <ModalBox title="Select model">
        <p className="desc">Conversation history may be sent to the model you choose. Demo runs offline.</p>
        <div className="y-scroll">
          {v.models.map((m) => (
            <button
              key={m.id}
              className="choice"
              onClick={async () => {
                await call('model', { project: p.id, thread: id, model: m.id })
                close()
              }}
            >
              <ModelIcon m={m} />
              <span className="grow cut">{m.label}</span>
              {m.id === p.threads.find((t) => t.id === id)?.model && <Check size={16} />}
            </button>
          ))}
        </div>
        <button className="secondary" onClick={() => dialog('connections')}>
          Manage connections
        </button>
      </ModalBox>
    )
  if (modal === 'team') {
    const demo = model === 'demo'
    return (
      <ModalBox title={id === 'demo' ? 'Offline team demo' : 'Project team'}>
        {id !== 'demo' && (
          <label className="field">
            Coordinator
            <ModelSelect value={model} onChange={setModel} />
          </label>
        )}
        <label className="checkline">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          Allow the coordinator to delegate
        </label>
        {demo ? (
          <p className="desc">
            Demo uses simulated responses and keeps your data on this PC. Send a message with delegation on to
            see two worker threads.
          </p>
        ) : (
          auto && (
            <>
              <p className="desc">
                Choose workers who may receive tasks and project context. Up to three can work at once.
              </p>
              <div className="y-scroll">
                {v.models
                  .filter((m) => m.provider !== 'demo')
                  .map((m) => (
                    <label key={m.id} className="flex" style={{ padding: 5, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={team.includes(m.id)}
                        onChange={(e) =>
                          setTeam(e.target.checked ? [...team, m.id] : team.filter((x) => x !== m.id))
                        }
                      />
                      <ModelIcon m={m} />
                      {m.label}
                      <span className="desc" style={{ marginLeft: 'auto' }}>
                        {tier(m.id)}
                      </span>
                    </label>
                  ))}
              </div>
              <label className="field">
                Review workers' changes
                <select value={review} onChange={(e) => setReview(e.target.value as ReviewPolicy)}>
                  {reviewPolicies.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="desc">
                The coordinator gives simple jobs to the smallest model on the team. Reviews by a second model
                cost extra tokens, so by default only risky or large changes get one.
              </p>
            </>
          )
        )}
        <button
          className="primary"
          disabled={v.active.includes(coordinator.id) || (auto && !demo && !team.length)}
          onClick={async () => {
            if (model !== coordinator.model)
              await call('model', { project: p.id, thread: coordinator.id, model })
            await save({ team, auto, review })
            if (demo && id === 'demo')
              await call('send', {
                project: p.id,
                thread: coordinator.id,
                text: 'Show how two agents can work together on a new feature.',
              })
          }}
        >
          {demo && id === 'demo' ? 'Start offline demo' : 'Save team'}
        </button>
      </ModalBox>
    )
  }
  if (modal === 'addFile')
    return (
      <ModalBox title="New text file">
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="notes.md" />
        <button
          className="primary"
          disabled={!q}
          onClick={() => dialog('editor', (id ? id + '/' : '') + name.trim())}
        >
          Open editor
        </button>
      </ModalBox>
    )
  if (modal === 'notes' && id === 'general')
    return (
      <ModalBox title="General instructions" wide dirty={name !== (v.general || '')}>
        <p className="desc">
          Included with every thread in every project, before the project's own instructions. Vector starts
          you with rules for managing git and keeping files organized. Leave out secrets and private
          credentials.
        </p>
        <textarea className="edit" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <button
          className="primary"
          onClick={async () => {
            await call('general', { text: name })
            close()
          }}
        >
          Save
        </button>
      </ModalBox>
    )
  if (modal === 'notes')
    return (
      <ModalBox
        title={id === 'memory' ? 'Project memory' : 'Project instructions'}
        wide
        dirty={name !== (id === 'memory' ? p.memory : p.instructions)}
      >
        <p className="desc">
          Included with every thread in this project. Leave out secrets and private credentials.
        </p>
        <textarea className="edit" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <button className="primary" onClick={() => save({ [id]: name })}>
          Save
        </button>
      </ModalBox>
    )
  return null
}
