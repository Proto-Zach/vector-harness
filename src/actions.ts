import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'

const str = z.string().max(2000)
const specs = {
  list: { folder: str.optional() },
  read: { file: str },
  write: { file: str, text: z.string().max(1024 * 1024) },
  memory: { note: z.string().trim().min(1).max(4000) },
  command: { host: str.optional(), cmd: z.string().trim().min(1).max(8000) },
  browse: { action: z.enum(['open', 'click', 'fill', 'snapshot']), value: str.optional() },
  desktop: { action: z.enum(['inspect', 'press', 'replace']), key: str.optional(), text: str.optional() },
  delegate: {
    jobs: z
      .array(z.object({ model: str, title: str.min(1), task: z.string().min(1).max(8000) }))
      .min(1)
      .max(3),
  },
}
export type Action = keyof typeof specs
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
export async function connectTools(execute: (name: Action, args: any) => Promise<string>) {
  const server = new McpServer({ name: 'vector-tools', version: '1.0.0' })
  const client = new Client({ name: 'vector', version: '1.0.0' })
  for (const name of Object.keys(specs) as Action[]) {
    server.registerTool(name, { inputSchema: z.object(specs[name]).strict() }, async (args) => ({
      content: [{ type: 'text' as const, text: await execute(name, args) }],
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
