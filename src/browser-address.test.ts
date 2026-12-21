import test from 'node:test'
import assert from 'node:assert/strict'
import { mayNavigate, mayShareText, normalize, resolveLoad } from './browser-address.js'

test('typed addresses keep working as before', () => {
  assert.equal(normalize('example.com'), 'https://example.com')
  assert.equal(normalize('  https://example.com/a  '), 'https://example.com/a')
  assert.equal(normalize('http://localhost:5173'), 'http://localhost:5173')
  assert.equal(normalize('localhost:5173/x'), 'https://localhost:5173/x')
})

test('Windows paths become file URLs', () => {
  assert.equal(normalize('C:\\Docs\\GUIDE.html'), 'file:///C:/Docs/GUIDE.html')
  assert.equal(normalize('"C:\\My Docs\\a.pdf"'), 'file:///C:/My%20Docs/a.pdf')
  assert.equal(normalize('c:/docs/a.txt'), 'file:///c:/docs/a.txt')
  assert.match(normalize('\\\\server\\share\\a.html'), /^file:\/\/server\/share\/a\.html$/)
})

test('the user can open local files, agents cannot', () => {
  assert.deepEqual(resolveLoad('file:///C:/Docs/GUIDE.html', 'user'), { url: 'file:///C:/Docs/GUIDE.html' })
  assert.deepEqual(resolveLoad('C:\\Docs\\a.pdf', 'user'), { url: 'file:///C:/Docs/a.pdf' })
  assert.match((resolveLoad('file:///C:/Users/x/.ssh/id_rsa', 'agent') as any).error, /Agents can only open http/)
  assert.match((resolveLoad('C:\\secret.txt', 'agent') as any).error, /Agents/)
  assert.deepEqual(resolveLoad('https://example.com', 'agent'), { url: 'https://example.com' })
})

test('other schemes stay blocked', () => {
  for (const raw of ['javascript:alert(1)', 'vector://app/', 'data:text/html,x', 'about:blank'])
    for (const source of ['user', 'agent'] as const) assert.ok('error' in resolveLoad(raw, source), raw)
})

test('web pages cannot navigate to local files', () => {
  assert.equal(mayNavigate('https://evil.test/', 'file:///C:/Windows/win.ini'), false)
  assert.equal(mayNavigate('file:///C:/Docs/GUIDE.html', 'file:///C:/Docs/README.md'), true)
  assert.equal(mayNavigate('file:///C:/Docs/GUIDE.html', 'https://github.com/'), true)
  assert.equal(mayNavigate('file:///C:/Docs/GUIDE.html', 'javascript:alert(1)'), false)
})

test('local pages cannot link to network shares', () => {
  assert.equal(mayNavigate('file:///C:/Docs/a.html', 'file://attacker.test/share/x'), false)
  assert.equal(mayNavigate('file:///C:/Docs/a.html', 'file://localhost/C:/Docs/b.html'), true)
})

test('local page text is not shared with agents', () => {
  assert.equal(mayShareText('file:///C:/Docs/GUIDE.html'), false)
  assert.equal(mayShareText('https://example.com/'), true)
  assert.equal(mayShareText(''), true)
})
