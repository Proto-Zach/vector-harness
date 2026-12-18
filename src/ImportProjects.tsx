/// <reference types="vite/client" />
import { useEffect, useState } from 'react'
import { CheckCircle2, FileJson, FolderOpen, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import { ModalBox, call, errorText, useRoom, when } from './ui-base.js'
import type { ImportItem, ImportPreview, ImportResult, ImportScan } from './import-types.js'
import './import-projects.css'

const names = { claude: 'Claude', codex: 'Codex' }
type Source = 'importScan' | 'importExport'
type State = 'scanning' | 'picking' | 'importing' | 'opening' | ''

function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null
  return (
    <details className="import-warnings" open>
      <summary>{items.length === 1 ? 'One warning' : items.length + ' warnings'}</summary>
      <ul>
        {items.map((text, index) => (
          <li key={index}>{text}</li>
        ))}
      </ul>
    </details>
  )
}

function Preview({
  project,
  item,
  update,
}: {
  project: ImportPreview
  item?: ImportItem
  update: (item?: ImportItem) => void
}) {
  const [expanded, expand] = useState(false)
  const [search, setSearch] = useState('')
  const available = project.chats.filter((chat) => !chat.imported)
  const skipped = project.chats.length - available.length
  const selected = new Set(item?.chats)
  const hasOptions = !!(available.length || project.instructions || project.documents)
  const alreadyAdded = !!project.existing && !hasOptions
  const chats = available.filter((chat) => chat.title.toLowerCase().includes(search.trim().toLowerCase()))
  return (
    <article className={item ? 'import-project picked' : 'import-project'}>
      <label className="import-pick">
        <input
          type="checkbox"
          aria-label={'Select ' + names[project.provider] + ' project ' + project.name}
          checked={!!item}
          disabled={alreadyAdded}
          onChange={(e) => {
            update(
              e.target.checked
                ? { id: project.id, instructions: false, documents: false, chats: [] }
                : undefined,
            )
            expand(false)
            setSearch('')
          }}
        />
        <span className="grow">
          <span className="import-title">
            <strong>{project.name}</strong>
            <span className={'tag ' + project.provider}>{names[project.provider]}</span>
          </span>
          {project.existing && (
            <span className="import-merge">
              {alreadyAdded ? 'Already added · ' : 'Merge into '}
              {project.existing}
            </span>
          )}
          {project.root ? (
            <span className="import-path">
              <FolderOpen size={13} />
              {project.root}
            </span>
          ) : (
            !project.existing && <small>Vector will create a new folder.</small>
          )}
          <small className="import-count">
            {available.length} {available.length === 1 ? 'chat' : 'chats'} available
            {!!skipped && ' · ' + skipped + ' already imported, skipped'}
            {project.instructions && ' · Instructions available'}
            {!!project.documents &&
              ' · ' + project.documents + (project.documents === 1 ? ' text document' : ' text documents')}
          </small>
        </span>
      </label>
      {item && hasOptions && (
        <div className="import-options">
          {project.existing && !item.instructions && !item.documents && !item.chats.length && (
            <small>Choose what to add to this project.</small>
          )}
          <div className="import-row">
            {project.instructions && (
              <label>
                <input
                  type="checkbox"
                  checked={item.instructions}
                  onChange={(e) => update({ ...item, instructions: e.target.checked })}
                />
                Project instructions
              </label>
            )}
            {!!project.documents && (
              <label>
                <input
                  type="checkbox"
                  checked={!!item.documents}
                  onChange={(e) => update({ ...item, documents: e.target.checked })}
                />
                Text documents ({project.documents})
              </label>
            )}
            {!!available.length && (
              <>
                <label>
                  <input
                    type="checkbox"
                    ref={(el) => {
                      if (el) el.indeterminate = selected.size > 0 && selected.size < available.length
                    }}
                    checked={selected.size === available.length}
                    onChange={(e) =>
                      update({ ...item, chats: e.target.checked ? available.map((c) => c.id) : [] })
                    }
                  />
                  All chats ({selected.size}/{available.length})
                </label>
                <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
                  {expanded ? 'Hide chats' : 'Choose chats'}
                </button>
              </>
            )}
          </div>
          {expanded && (
            <div className="import-chat-picker">
              {available.length > 5 && (
                <input
                  type="search"
                  placeholder="Find a chat"
                  aria-label="Find a chat"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              )}
              <div className="import-chats">
                {!chats.length && <small>No matching chats.</small>}
                {chats.map((chat) => (
                  <label key={chat.id}>
                    <input
                      type="checkbox"
                      checked={selected.has(chat.id)}
                      onChange={(e) => {
                        const ids = new Set(selected)
                        if (e.target.checked) ids.add(chat.id)
                        else ids.delete(chat.id)
                        update({ ...item, chats: Array.from(ids) })
                      }}
                    />
                    <span className="grow">{chat.title || 'Untitled chat'}</span>
                    {chat.at > 0 && <small>{when(chat.at)}</small>}
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </article>
  )
}

export function ImportProjects() {
  const { dialog, select } = useRoom()
  const [scan, setScan] = useState<ImportScan>()
  const [result, setResult] = useState<ImportResult>()
  const [state, setState] = useState<State>('scanning')
  const [error, setError] = useState('')
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [selection, setSelection] = useState(new Map<string, ImportItem>())
  const [source, setSource] = useState<Source>('importScan')
  const busy = !!state

  async function load(op: Source) {
    setError('')
    setState(op === 'importScan' ? 'scanning' : 'picking')
    try {
      const next: ImportScan | null = await call(op)
      if (!next) return
      setScan(next)
      setSource(op)
      setSelection(new Map())
      setQuery('')
      setFilter('all')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setState('')
    }
  }
  useEffect(() => {
    void load('importScan')
  }, [])
  useEffect(
    () => () => {
      if (scan) void call('importClear', { scan: scan.id }).catch(() => {})
    },
    [scan],
  )

  const items = Array.from(selection.values())
  const chatCount = items.reduce((total, item) => total + item.chats.length, 0)
  const instructionCount = items.filter((item) => item.instructions).length
  const documentCount =
    scan?.projects.reduce(
      (sum, project) => sum + (selection.get(project.id)?.documents ? (project.documents ?? 0) : 0),
      0,
    ) ?? 0
  const missingOptions = scan?.projects.some((project) => {
    const item = selection.get(project.id)
    return project.existing && item && !item.instructions && !item.documents && !item.chats.length
  })
  const term = query.trim().toLowerCase()
  const shown =
    scan?.projects.filter(
      (project) =>
        (filter === 'all' || project.provider === filter) &&
        [project.name, project.existing, project.root].some((text) => text?.toLowerCase().includes(term)),
    ) ?? []

  async function submit() {
    if (!scan || !items.length || busy || missingOptions) return
    setState('importing')
    setError('')
    try {
      setResult(await call('importProjects', { scan: scan.id, items }))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setState('')
    }
  }

  async function openProject() {
    if (!result?.projectId || busy) return
    setState('opening')
    setError('')
    try {
      await select(result.projectId)
      dialog('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setState('')
    }
  }

  if (result)
    return (
      <ModalBox title="Import projects" wide>
        <section className="y-scroll import-result">
          <h3 role="status">
            <CheckCircle2 size={19} />
            Import complete
          </h3>
          <dl>
            {Object.entries({
              'Projects created': result.created,
              'Projects updated': result.updated,
              'Chats imported': result.chats,
              ...(result.documents === undefined ? {} : { 'Text documents': result.documents }),
              Skipped: result.skipped,
            }).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
          <Warnings items={result.warnings} />
        </section>
        {error && (
          <p className="import-error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button onClick={() => dialog('')}>Done</button>
          {result.projectId && (
            <button className="primary" disabled={busy} onClick={openProject}>
              {busy ? 'Opening…' : 'Open project'}
            </button>
          )}
        </div>
      </ModalBox>
    )

  return (
    <ModalBox title="Import projects" wide>
      <div className="import-source">
        <div className="import-row">
          <button className="secondary" disabled={busy} onClick={() => load('importScan')}>
            <RefreshCw size={15} />
            {source === 'importScan' ? 'Rescan this PC' : 'Scan this PC'}
          </button>
          <button className="secondary" disabled={busy} onClick={() => load('importExport')}>
            <FileJson size={16} />
            Open export
          </button>
          <small>Choose Claude JSON files or a ZIP archive.</small>
        </div>
        {!!items.length && <small>Loading another preview clears your selection.</small>}
      </div>
      <div className="import-row import-filters">
        <label className="grow">
          <Search size={15} />
          <input
            type="search"
            aria-label="Find projects"
            placeholder="Search projects or folders"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            disabled={busy}
          />
        </label>
        <select
          aria-label="Filter by provider"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          disabled={busy}
        >
          <option value="all">All providers</option>
          <option value="claude">Claude</option>
          <option value="codex">Codex</option>
        </select>
      </div>
      {error && (
        <p role="alert" className="import-error">
          {error}
        </p>
      )}
      <div key={scan?.id} className="y-scroll import-list" aria-busy={busy}>
        {state === 'scanning' || state === 'picking' ? (
          <div className="import-empty" role="status">
            <LoaderCircle size={16} className="loader" />
            {state === 'scanning' ? 'Looking for Claude and Codex projects…' : 'Opening Claude export…'}
          </div>
        ) : (
          <>
            {scan && <Warnings items={scan.warnings} />}
            {!shown.length && !error && (
              <div className="import-empty">
                {scan?.projects.length
                  ? 'No projects match these filters.'
                  : 'No projects found. Try a Claude export.'}
              </div>
            )}
            <fieldset disabled={busy} aria-label="Projects to import">
              {shown.map((project) => (
                <Preview
                  key={project.id}
                  project={project}
                  item={selection.get(project.id)}
                  update={(item) => {
                    setSelection((previous) => {
                      const next = new Map(previous)
                      if (item) next.set(project.id, item)
                      else next.delete(project.id)
                      return next
                    })
                  }}
                />
              ))}
            </fieldset>
          </>
        )}
      </div>
      <p className="import-trust">
        Vector uses existing folders in place and grants no new permissions. Chats are local snapshots visible
        to paired browsers. Selected instructions go to the model on the next request.
        {!!documentCount && ' Text documents are copied into a new local folder.'}
      </p>
      <div className="import-row import-bottom">
        <div className="grow" aria-live="polite">
          {items.length} {items.length === 1 ? 'project' : 'projects'} selected
          {missingOptions ? (
            <small>Choose content for each merge or deselect the project.</small>
          ) : (
            <small>
              {chatCount} {chatCount === 1 ? 'chat' : 'chats'} · {documentCount}{' '}
              {documentCount === 1 ? 'document' : 'documents'} · Instructions for {instructionCount}{' '}
              {instructionCount === 1 ? 'project' : 'projects'}
            </small>
          )}
        </div>
        {!!items.length && (
          <button onClick={() => setSelection(new Map())} disabled={busy}>
            Clear selection
          </button>
        )}
        <button className="primary" onClick={submit} disabled={busy || !items.length || !!missingOptions}>
          {state === 'importing' ? 'Importing…' : 'Import'}
        </button>
      </div>
    </ModalBox>
  )
}
