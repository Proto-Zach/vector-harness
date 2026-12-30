import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { maxActiveChats } from './shared.js'

const str = z.string().max(2000)
export const specs = {
  list: { folder: str.optional() },
  read: {
    file: str,
    offset: z.number().int().min(1).optional(),
    limit: z.number().int().min(1).max(5000).optional(),
  },
  search: { pattern: z.string().min(1).max(500), folder: str.optional() },
  edit: {
    file: str,
    old: z
      .string()
      .min(1)
      .max(256 * 1024),
    new: z.string().max(256 * 1024),
    all: z.boolean().optional(),
  },
  write: { file: str, text: z.string().max(1024 * 1024) },
  memory: { note: z.string().trim().min(1).max(4000) },
  command: { host: str.optional(), cmd: z.string().trim().min(1).max(8000) },
  browse: { action: z.enum(['open', 'click', 'fill', 'snapshot']), value: str.optional() },
  desktop: { action: z.enum(['inspect', 'press', 'replace']), key: str.optional(), text: str.optional() },
  team: {
    action: z.enum(['wait', 'reply', 'status']),
    worker: str.optional(),
    text: z.string().trim().max(8000).optional(),
  },
  ask_lead: { question: z.string().trim().min(1).max(4000) },
  progress: { note: z.string().trim().min(1).max(500) },
  panel: {
    action: z.enum(['list', 'open', 'command']),
    kind: str.optional(),
    state: z.record(z.string(), z.unknown()).optional(),
    panel: str.optional(),
    name: str.optional(),
    args: z.record(z.string(), z.unknown()).optional(),
  },
  delegate: {
    jobs: z
      .array(
        z.object({
          // Omitted: the team's smallest model.
          model: str.optional(),
          title: str.min(1),
          task: z.string().min(1).max(8000),
          // A review job runs read-only (Plan mode) whatever the coordinator's mode.
          review: z.boolean().optional(),
          // A board card the worker takes on, as 12 or 'K-12'.
          card: z.union([z.number().int().positive(), z.string().max(20)]).optional(),
        }),
      )
      .min(1)
      .max(maxActiveChats),
  },
  board: {
    action: z.enum(['list', 'add', 'update', 'move', 'note', 'pr']),
    id: z.union([z.number().int().positive(), z.string().max(20)]).optional(),
    title: z.string().max(200).optional(),
    description: z.string().max(8000).optional(),
    column: z.enum(['backlog', 'progress', 'review', 'pr', 'merged']).optional(),
    note: z.string().max(500).optional(),
    pr: z.string().max(500).optional(),
  },
  notepad: { search: str.optional() },
}
export type Action = keyof typeof specs

// What each tool does, in words the model reads. Native tool calling sends
// these with each tool's schema, so the system prompt no longer has to.
export const descriptions: Record<Action, string> = {
  list: 'List files and folders in the project. folder is a relative path; omit it or use "." for the project root.',
  read: 'Read a UTF-8 text file in the project, by relative path with forward slashes. Long files come back in pages: offset is the first line (from 1) and limit the number of lines. Read a file before editing it.',
  search:
    'Search project text files for a regular expression (JavaScript syntax). Returns path:line: text for each match, up to 100. folder limits the search to a relative folder. Use it to find code instead of reading whole files.',
  edit: 'Change part of a project text file: replace the exact text old with new. old must match the file exactly once, including whitespace and indentation; add surrounding lines to make it unique, or set all to true to replace every match. Read the file first; the edit fails if it changed since that read. Prefer edit to write for existing files.',
  write:
    'Create a project text file, or replace one entirely. text is the full new UTF-8 content. Read an existing file first; the write fails if it changed since that read. For changes to an existing file use edit instead.',
  memory:
    'Add a short note to the shared project memory that every thread sees. The user approves each note.',
  command:
    'Run one command. Omit host for local Windows PowerShell, or give the exact name of an SSH host enabled in Servers. The user approves commands.',
  browse:
    'Use the project browser. action open takes a URL, snapshot lists numbered controls, click takes a control number, fill takes "number text".',
  desktop:
    'Operate the shared desktop window. Call inspect first, then press or replace a single numbered control by key, then inspect again to verify.',
  team: 'Coordinate running workers. wait blocks until every worker has finished or one asks you a question. reply answers a question: worker is the worker id, text the answer. status shows the task board.',
  ask_lead:
    'Ask the coordinator a question and wait for the answer. Use it when the assignment is ambiguous or you need a decision; prefer it over guessing.',
  progress:
    'Post a short status note to the task board, such as what you are doing or have found. Does not wait.',
  panel:
    "Use the user's workspace panels (plots, chats, browsers, CAD, PCB, slicer and other tools). list shows the open panels, the kinds you can open and each kind's commands with their arguments. open takes kind and optional state, for example a plot with state {spec: a Vega-Lite spec with inline data values} or {file: relative path}. command takes panel (an id from list), name and args.",
  delegate:
    "Hand independent work to teammates. jobs holds 1 to 10 standalone assignments that run in parallel, each with a short title and an exact teammate model ID (omit it for the smallest teammate). Set review to true for a read-only review of another worker's changes. Set card to a board card number to link the worker to that card.",
  board:
    'Use the project kanban board. Card IDs look like K-12. list shows the cards (give id for one card in detail); add takes title and optional description and column; update changes title or description; move takes column (backlog, progress, review, merged; merged only once the card has a PR); note adds a history line; pr records the GitHub pull request URL and moves the card to PR open. In Plan mode only list and add work, and add goes to the backlog.',
  notepad:
    "Read the user's own notepad: their to-do list, calendar for the coming week and notes. Read only. search keeps what contains those words; omit it to see everything.",
}
// The same tools for the JSON loop, as compact signatures in the prompt.
export const signatures: Record<Action, string> = {
  list: '{folder?:relative path}',
  read: '{file,offset?:first line from 1,limit?:line count}',
  search: '{pattern:JavaScript regex,folder?:relative path}',
  edit: '{file,old:exact text matching once,new:replacement,all?:true to replace every match; read first}',
  write: '{file,text:full UTF-8 content, for new files or full rewrites; read first if existing}',
  command: '{cmd,host?:exact enabled SSH alias, omit for local Windows PowerShell}',
  browse: '{action:open|snapshot|click|fill,value:URL or control number or "number text"}',
  memory: '{note}',
  desktop: '{action:"inspect"|"press"|"replace",key?:string,text?:string}',
  team: '{action:"wait"|"reply"|"status",worker?:worker id,text?:answer}',
  ask_lead: '{question}',
  progress: '{note}',
  panel: '{action:"list"|"open"|"command",kind?,state?:object,panel?:panel id,name?:command,args?:object}',
  delegate:
    '{"jobs":[{"title":"short title","task":"standalone assignment","model?":"exact ID, default smallest","review?":true for read-only review,"card?":board card number}]}',
  board:
    '{action:"list"|"add"|"update"|"move"|"note"|"pr",id?:"K-12",title?,description?,column?:"backlog"|"progress"|"review"|"merged",note?,pr?:GitHub pull request URL}',
  notepad: '{search?:words to look for}',
}
// Which tools a turn is offered. Delegation is for a team coordinator and the
// desktop only while a window is shared with this project.
// Workers (threads started by the coordinator) can report progress and ask
// the coordinator questions.
export function offered(o: {
  delegate: boolean
  desktop: boolean
  worker?: boolean
  panels?: boolean
  notepad?: boolean
}): Action[] {
  const names: Action[] = ['list', 'read', 'search', 'edit', 'write', 'memory', 'command', 'browse', 'board']
  // Panels live in the desktop window, so they are offered only while it is open.
  if (o.panels) names.push('panel')
  // Only while Vector is connected to the site that keeps the notepad.
  if (o.notepad) names.push('notepad')
  if (o.desktop) names.push('desktop')
  if (o.delegate) names.push('delegate', 'team')
  if (o.worker) names.push('progress', 'ask_lead')
  return names
}
// The short label shown for a tool call: the file or folder it touches.
export function subject(name: Action, args: Record<string, unknown>) {
  if (name === 'read' || name === 'write' || name === 'edit') return String(args.file)
  if (name === 'search') return String(args.pattern) + (args.folder ? ' in ' + args.folder : '')
  if (name === 'list') return String(args.folder || '.')
  if (name === 'panel') return [args.action, args.kind || args.panel, args.name].filter(Boolean).join(' ')
  if (name === 'notepad') return String(args.search ?? '')
  if (name === 'board') {
    const id = args.id === undefined ? '' : String(args.id).replace(/^(?:K-)?/i, 'K-')
    return [args.action, id].filter(Boolean).join(' ')
  }
  return ''
}
export function parseAction(s: string) {
  const clean = s
    .trim()
    .replace(/^```(?:json)?\s*/, '')
    .replace(/```$/, '')
    .trim()
  if (!clean.startsWith('{') || !clean.endsWith('}')) return
  try {
    const data = JSON.parse(clean)
    if (
      data?.vector === 1 &&
      typeof data.tool === 'string' &&
      Object.hasOwn(specs, data.tool) &&
      data.args &&
      typeof data.args === 'object'
    )
      return { name: data.tool as Action, arguments: data.args as Record<string, unknown> }
  } catch {
    /* Plain text can contain JSON examples. */
  }
}
// A private in-memory MCP connection per run. The renderer and the network
// never receive a listening socket or a way to impersonate a running thread.
const textOf = (o: string | { text: string; image?: string }) =>
  typeof o === 'string'
    ? o
    : o.text + (o.image ? '\n[An image was returned; this model loop cannot show it.]' : '')
export async function connectTools(execute: (name: Action, args: any) => Promise<string | { text: string }>) {
  const server = new McpServer({ name: 'vector-tools', version: '1.0.0' })
  const client = new Client({ name: 'vector', version: '1.0.0' })
  for (const name of Object.keys(specs) as Action[]) {
    server.registerTool(name, { inputSchema: z.object(specs[name]).strict() }, async (args) => ({
      // The JSON loop sends text only; an image result keeps its description.
      content: [{ type: 'text' as const, text: textOf(await execute(name, args)) }],
    }))
  }
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(a)
  await client.connect(b)
  return {
    async call(req: { name: Action; arguments: Record<string, unknown> }, signal: AbortSignal) {
      signal.throwIfAborted()
      const result = await client.callTool(req, undefined, { signal, timeout: 30 * 60 * 1000 })
      const items = result.content as { type: string; text: string }[]
      const body = items
        .filter((i) => i.type === 'text')
        .map((i) => i.text)
        .join('\n')
      if (result.isError) throw Error(body)
      return body
    },
    async close() {
      await client.close()
      await server.close()
    },
  }
}
