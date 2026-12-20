import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { commandLine, parseHosts, redact, Tools, webURL } from './tools.js'
import type { Project } from './shared.js'

function fixture(t: TestContext, timeout?: number) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'project-tool-test-')))
  const tools = new Tools(join(root, 'browsers'), { headless: true, timeout })
  const project = { root, id: 'one', hosts: [] } as unknown as Project
  const { signal } = new AbortController()
  t.after(async () => {
    await tools.cleanup()
    rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 })
  })
  return { tools, project, signal }
}

test('SSH only offers explicit aliases, and no unapproved name can become a flag', async (t) => {
  const { tools, project, signal } = fixture(t)
  const hosts = parseHosts(
    'Host orchard orchard2 !blocked *.dev -option\nhost=lab\n Host "orchard"\nHost *\nMatch all\n  HostName test\n',
  )
  assert.deepEqual(hosts, ['lab', 'orchard', 'orchard2'])
  tools.hosts = () => hosts
  project.hosts = ['-option']
  for (const host of ['-option', 'orchard', 'missing']) {
    await assert.rejects(
      tools.run(project, host, 'status', signal, () => {}),
      /enabled host/,
    )
  }
  const { args } = commandLine('orchard', 'service status')
  assert.deepEqual(args.slice(-2), ['orchard', 'service status'])
  for (const flag of ['-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', '-a'])
    assert.ok(args.includes(flag))
})

test('best-effort filter hides common tokens, credentials and terminal control sequences', () => {
  for (const sample of [
    'Authorization: Bearer dontshow',
    'api_key=dontshow',
    'AWS_SECRET_ACCESS_KEY=dontshow',
    '{"access_token":"dontshow"}',
    'https://user:dontshow@host/path?token=dontshow',
    '-----BEGIN OPENSSH PRIVATE KEY-----\ndontshow\n-----END OPENSSH PRIVATE KEY-----',
    'set-cookie: name=dontshow; Secure',
    'password="dontshow this"',
  ])
    assert.doesNotMatch(redact(sample), /dontshow/)
  assert.equal(redact('\x1b[35mHello\x1b[0m'), 'Hello')
})

test('run streams project-local output after filtering and reports exit code', async (t) => {
  const { tools, project, signal } = fixture(t)
  let stream = ''
  const cmd =
    process.platform === 'win32'
      ? "Write-Output 'hello'; [Console]::Write('token='); [Console]::WriteLine('sensitive'); exit 4"
      : "printf 'hello\\ntoken=sensitive\\n'; exit 4"
  const result = await tools.run(project, '', cmd, signal, (value) => {
    stream += value
  })
  assert.equal(result, stream)
  assert.match(stream, /hello/)
  assert.match(stream, /\[exit 4\]/)
  assert.doesNotMatch(stream, /sensitive/)
})

test('cancelled and timed-out local jobs reject', async (t) => {
  const { tools, project, signal } = fixture(t, 120)
  const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 4' : 'sleep 4'
  const controller = new AbortController()
  const job = tools.run(project, '', command, controller.signal, () => {})
  controller.abort()
  await assert.rejects(job, /cancelled/)
  await assert.rejects(
    tools.run(project, '', command, signal, () => {}),
    /timed out/,
  )
})

test('command output is bounded and multiline private keys stay out of the live stream', async (t) => {
  const { tools, project, signal } = fixture(t)
  let stream = ''
  const command =
    process.platform === 'win32'
      ? "Write-Output '-----BEGIN PRIVATE KEY-----','sensitive','-----END PRIVATE KEY-----'; Write-Output ('x' * 80000); Write-Output ('y' * 70000); Write-Output 'last line'"
      : "printf '%s\\n' '-----BEGIN PRIVATE KEY-----' 'sensitive' '-----END PRIVATE KEY-----'; printf '%80000s\\n' x; printf '%70000s\\n' y; printf 'last line\\n'"
  const result = await tools.run(project, '', command, signal, (text) => (stream += text))
  assert.equal(stream, result)
  assert.doesNotMatch(result, /sensitive/)
  assert.match(result, /the middle is omitted/)
  // The end of the output survives: errors and summaries come last.
  assert.match(result, /KiB omitted\]\n[\s\S]*last line\r?\n\n\[exit 0\]$/)
  assert.ok(result.length < 84_000)
})

test('browser rejects file URLs and embedded credentials before launching', async (t) => {
  const { tools, project, signal } = fixture(t)
  for (const url of ['file:///hello', 'javascript:alert(0)', 'http://user:password@host/']) {
    await assert.rejects(tools.browser(project, 'open', url, signal), /http or https/)
  }
  assert.equal(webURL('https://example.org'), 'https://example.org/')
})

test(
  'real project browser on a loopback fixture: controls, stale IDs, takeover, cookie isolation',
  { skip: process.platform !== 'win32', timeout: 65_000 },
  async (t) => {
    const { tools, project, signal } = fixture(t)
    const server = createServer((_, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end(
        '<!doctype html><title>Browser test</title><input id="query" placeholder="Find"><input type="password" placeholder="secret">' +
          "<button onclick=\"document.cookie='visited=yes';document.getElementById('status').innerText=document.getElementById('query').value\">Go</button>" +
          '<p id="status"></p><script>document.getElementById("status").innerText=document.cookie||"first visit"</script>',
      )
    })
    server.listen(0, '127.0.0.1')
    t.after(() => {
      server.closeAllConnections()
      server.close()
    })
    await once(server, 'listening')
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const url = 'http://127.0.0.1:' + address.port
    const browser = (action: string, value = '') => tools.browser(project, action, value, signal)
    const first = await browser('open', url)
    assert.match(first.text, /first visit/)
    assert.doesNotMatch(first.text, /secret/)
    const field = first.text.match(/\[(\d+)\] input Find/)?.[1]
    assert.ok(field)
    const filled = await browser('fill', field + ' Sample')
    const button = filled.text.match(/\[(\d+)\] button Go/)?.[1]
    assert.ok(button)
    await assert.rejects(browser('fill', field + ' Stale'), /expired/)
    assert.match((await browser('click', button)).text, /Sample/)
    await browser('pause')
    await assert.rejects(browser('snapshot'), /manual control/)
    await browser('resume')
    assert.match((await browser('snapshot')).image || '', /^data:image\/jpeg;base64,/)
    assert.match((await browser('open', url)).text, /visited=yes/)
    const second = await tools.browser({ ...project, id: 'two' }, 'open', url, signal)
    assert.match(second.text, /first visit/)
    await browser('close')
    await assert.rejects(browser('snapshot'), /Open a project URL/)
  },
)
