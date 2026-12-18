/// <reference types="vite/client" />
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowUpRight, Boxes, FileText, Folder, Plus, RefreshCw } from 'lucide-react'
import type { Candidate, Change, Link, Preview } from './environments.js'
import type { Project, View } from './shared.js'
import { call, errorText, IconBtn, useRoom, when } from './ui-base.js'
import './environments.css'

type Props = { project: Project; view: View }
export function Environments(props: Props) {
  return <Drafts key={props.project.id} {...props} />
}

function Drafts({ project: p, view }: Props) {
  const { select, notice } = useRoom()
  const [links, setLinks] = useState<Link[]>([])
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [working, setWorking] = useState(false)
  const [name, setName] = useState((p.name + ' draft').slice(0, 100))
  const [picked, setPicked] = useState<string[]>([])
  const [files, setFiles] = useState<Candidate[]>([])
  const [folder, setFolder] = useState('')
  const [selected, setSelected] = useState<Link>()
  const [changes, setChanges] = useState<Change[]>([])
  const [skipped, setSkipped] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  const label = (id: string) => view.projects.find((item) => item.id === id)?.name || 'Unavailable project'
  const invoke = (op: string, args: Record<string, unknown> = {}) => call(op, { project: p.id, ...args })
  useEffect(() => {
    let stale = false
    call('environmentList', { project: p.id })
      .then((v) => {
        if (!stale) setLinks(v)
      })
      .catch((err) => {
        if (!stale) setError(errorText(err))
      })
    return () => {
      stale = true
    }
  }, [p.id, view.projects.length])
  async function act(run: () => Promise<void>) {
    if (working) return
    setError('')
    setWorking(true)
    try {
      await run()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setWorking(false)
    }
  }
  const browse = (path: string) =>
    act(async () => {
      const entries = await invoke('environmentFiles', { folder: path })
      setFiles(entries)
      setFolder(path)
      setCreating(true)
    })
  async function load(link: Link) {
    const data = await invoke('environmentReview', { draft: link.draft })
    setPreview(undefined)
    setSelected(link)
    setChanges(data.changes)
    setSkipped(!!data.skipped)
  }
  function create() {
    void act(async () => {
      const id = await invoke('environmentCreate', { name, files: picked })
      setCreating(false)
      setPicked([])
      notice('Draft created. The original files are unchanged.')
      select(id)
    })
  }
  function apply() {
    if (!selected || !preview) return
    void act(async () => {
      await invoke('environmentApply', { draft: selected.draft, file: preview.file, hash: preview.hash })
      notice('Applied ' + preview.file + ' to ' + label(selected.parent))
      await load(selected)
    })
  }
  return (
    <section className="env-panel y-scroll">
      <div className="flex">
        {selected || creating ? (
          <IconBtn
            title="Back to environments"
            onClick={() => {
              setCreating(false)
              setSelected(undefined)
              setError('')
              setPreview(undefined)
            }}
          >
            <ArrowLeft size={17} />
          </IconBtn>
        ) : (
          <Boxes size={21} />
        )}
        <h2 className="grow">{creating ? 'New draft' : selected ? 'Review changes' : 'Environments'}</h2>
        {selected && (
          <IconBtn title="Refresh changes" disabled={working} onClick={() => act(() => load(selected))}>
            <RefreshCw size={16} />
          </IconBtn>
        )}
        {!selected && !creating && !links.some((l) => l.draft === p.id) && (
          <button className="secondary" disabled={working} onClick={() => browse('')}>
            <Plus size={16} />
            New draft
          </button>
        )}
      </div>
      {error && (
        <p className="env-error" role="alert">
          {error}
        </p>
      )}
      {creating ? (
        <div className="env-form">
          <label>
            Draft name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
          </label>
          <p>
            Choose up to 50 text files, 8 MB total. Hidden files, common secret names, and build outputs are
            filtered. Check your selection for private information.
          </p>
          <div className="flex">
            {folder && (
              <IconBtn title="Parent folder" onClick={() => browse(folder.split('/').slice(0, -1).join('/'))}>
                <ArrowLeft size={17} />
              </IconBtn>
            )}
            <strong>{folder || p.name}</strong>
          </div>
          <div className="env-picker">
            {!files.length && <p>No eligible files in this folder.</p>}
            {files.map((file) =>
              file.dir ? (
                <button key={file.path} disabled={working} onClick={() => browse(file.path)}>
                  <Folder size={16} />
                  {file.name}
                </button>
              ) : (
                <label key={file.path}>
                  <input
                    type="checkbox"
                    checked={picked.includes(file.path)}
                    disabled={!picked.includes(file.path) && picked.length >= 50}
                    onChange={(e) =>
                      setPicked(
                        e.target.checked
                          ? [...picked, file.path]
                          : picked.filter((path) => path !== file.path),
                      )
                    }
                  />
                  {file.name}
                </label>
              ),
            )}
          </div>
          <details>
            <summary>{picked.length} files selected</summary>
            {picked.map((path) => (
              <label key={path}>
                <input
                  type="checkbox"
                  checked
                  onChange={() => setPicked(picked.filter((item) => item !== path))}
                />
                {path}
              </label>
            ))}
          </details>
          <button className="primary" disabled={working || !name.trim() || !picked.length} onClick={create}>
            Create and open draft
          </button>
        </div>
      ) : selected ? (
        <div>
          <p>
            Review files from <strong>{label(selected.draft)}</strong> before applying them individually to{' '}
            <strong>{label(selected.parent)}</strong>. Existing files keep their version history. Deleted
            files are never removed.
          </p>
          {!changes.length && <p>No changes to apply.</p>}
          {skipped && <p>Some files were unavailable, restricted, or beyond the review limit.</p>}
          {changes.map((item) => (
            <button
              key={item.file}
              className={'env-change' + (preview?.file === item.file ? ' chosen' : '')}
              title={
                item.state === 'Conflict'
                  ? 'Original changed. Resolve manually to avoid overwriting work.'
                  : item.file
              }
              disabled={working || item.state === 'Conflict'}
              onClick={() =>
                act(async () => {
                  setPreview(undefined)
                  setPreview(await invoke('environmentPreview', { draft: selected.draft, file: item.file }))
                })
              }
            >
              <FileText size={15} />
              <span className="grow">{item.file}</span>
              <span className="tag">{item.state}</span>
            </button>
          ))}
          {preview && (
            <div className="env-preview">
              <h3>{preview.file}</h3>
              <div>
                <section>
                  <small>Original</small>
                  <pre>{preview.original || 'Empty'}</pre>
                </section>
                <section>
                  <small>Draft</small>
                  <pre>{preview.draft || 'Empty'}</pre>
                </section>
              </div>
              <button className="primary" onClick={apply} disabled={working}>
                Apply to original
              </button>
            </div>
          )}
        </div>
      ) : (
        <>
          <p>
            Drafts use separate copies of the files you choose, with fresh conversations and permissions. They
            provide no operating system sandbox. Commands still require approval and can access your computer.
          </p>
          {links.length === 0 && (
            <p className="env-empty">
              Create a draft to try changes without editing your original files. Come back here to review the
              result.
            </p>
          )}
          {links.map((link) => {
            const isDraft = link.draft === p.id
            const target = isDraft ? link.parent : link.draft
            return (
              <article key={link.draft}>
                <small>
                  {isDraft ? 'Original project' : 'Draft'} · {when(link.created)} · {link.count} tracked{' '}
                  {link.count === 1 ? 'file' : 'files'}
                </small>
                <div className="flex">
                  <h3 className="grow">{label(target)}</h3>
                  <button disabled={working} onClick={() => select(target)}>
                    Open
                    <ArrowUpRight size={15} />
                  </button>
                  <button className="secondary" disabled={working} onClick={() => act(() => load(link))}>
                    Review
                  </button>
                </div>
              </article>
            )
          })}
        </>
      )}
    </section>
  )
}
