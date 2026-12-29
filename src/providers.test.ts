import test from 'node:test'
import assert from 'node:assert/strict'
import { codexProcess, complete } from './providers.js'
import type { Model } from './shared.js'

const model: Model = {
  id: 'ollama:example',
  provider: 'ollama',
  model: 'example',
  label: 'Example',
  vision: true,
  tools: false,
}

test('local vision streams with arbitrary split UTF-8 packets and no trailing newline', async (t) => {
  const calls: string[] = []
  const chunks: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push(url)
    assert.equal(options.redirect, 'error')
    if (url.endsWith('/show'))
      return Response.json({
        details: { family: 'test' },
        capabilities: ['completion', 'vision'],
        model_info: { 'test.context_length': 131072 },
      })
    const payload = JSON.parse(String(options.body))
    // Ollama's small default window would drop most of the history silently.
    assert.deepEqual(payload.options, { num_ctx: 16384 })
    assert.deepEqual(payload.messages, [
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'question', images: ['AQI='] },
    ])
    const bytes = new TextEncoder().encode(
      '{"message":{"content":"你好"}}\n{"message":{"content":"!"},"done":true}',
    )
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        },
      }),
    )
  })
  const answer = await complete(
    model,
    'rules',
    'question',
    'data:image/png;base64,AQI=',
    new AbortController().signal,
    (c) => chunks.push(c),
  )
  assert.equal(answer, '你好!')
  assert.deepEqual(chunks, ['你好', '!'])
  assert.deepEqual(calls, ['http://127.0.0.1:11434/api/show', 'http://127.0.0.1:11434/api/chat'])
})

test('cloud-hosted Ollama models never receive project input', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    assert.deepEqual(JSON.parse(String(options.body)), { model: 'example' })
    return Response.json({
      remote_model: 'private',
      details: { family: 'example' },
      capabilities: ['completion'],
    })
  })
  await assert.rejects(
    complete(model, 'rules', 'secret', undefined, new AbortController().signal, () => {}),
    /locally installed/,
  )
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('cancelled and incompatible requests fail before network access', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => {
    throw Error('unexpected fetch')
  })
  await assert.rejects(
    complete(model, 'rules', 'question', undefined, AbortSignal.abort(), () => {}),
    { name: 'AbortError' },
  )
  await assert.rejects(
    complete(
      { ...model, vision: false },
      'rules',
      'question',
      'data:image/png;base64,AQI=',
      new AbortController().signal,
      () => {},
    ),
    /vision model/,
  )
  assert.equal(fetchMock.mock.callCount(), 0)
})

test('a message with unusual line breaks from the CLI stays whole', async () => {
  const text = 'Burritos\u2028Serve warm\u2029\u{1f32f}'
  const line = Buffer.from(JSON.stringify({ text }) + '\r\n')
  // Cut in the middle of a character, and without a last newline.
  const script = `const b = Buffer.from('${line.toString('base64')}', 'base64')
process.stdout.write(b.subarray(0, 19)); setTimeout(() => process.stdout.write(Buffer.concat([b.subarray(19), Buffer.from('{"text":"last"}')])), 50)`
  const got: string[] = []
  await assert.rejects(async () => {
    const { signal } = new AbortController()
    for await (const { data } of codexProcess.stream(
      process.execPath,
      ['-e', script],
      process.cwd(),
      signal,
      () => {},
    ))
      got.push(data.text)
  }, /exited before finishing/)
  assert.deepEqual(got, [text, 'last'])
})

test('a CLI that is not there says so', async () => {
  const { signal } = new AbortController()
  await assert.rejects(
    codexProcess.stream('/no/such/program', [], process.cwd(), signal, () => {}).next(),
    /ENOENT/,
  )
})
