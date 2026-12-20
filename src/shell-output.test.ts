import test from 'node:test'
import assert from 'node:assert/strict'
import { tidyShellOutput } from './shell-output.js'

// Shape of real Windows PowerShell 5.1 output from `git stash push -u 2>&1`.
const sample =
  "git : warning: in the working copy of '.t/EnvironmentPanel.js', LF will be replaced by CRLF the next time Git touches \r\n" +
  'it\r\n' +
  'At line:2 char:69\r\n' +
  '+ ... cation .test-out/pr-guide; git stash push -u -q -m guide 2>&1; npx ts ...\r\n' +
  '+                                ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n' +
  '    + CategoryInfo          : NotSpecified: (warning: in the... Git touches it:String) [], RemoteException\r\n' +
  '    + FullyQualifiedErrorId : NativeCommandError\r\n' +
  ' \r\n' +
  "warning: in the working copy of '.t/FeedbackUI.js', LF will be replaced by CRLF the next time Git touches it\n" +
  "warning: in the working copy of '.t/Lab.js', LF will be replaced by CRLF the next time Git touches it\n" +
  'tsc exit: 0\r\n' +
  '\n[exit 0]'

test('PowerShell native-command noise and git line-ending warnings collapse to one line', () => {
  const out = tidyShellOutput(sample)
  assert.doesNotMatch(out, /NativeCommandError|CategoryInfo|At line:/)
  assert.doesNotMatch(out, /working copy of/)
  assert.match(out, /^git: 3 files: "LF will be replaced by CRLF" \(line-ending warnings, harmless\)\n/)
  assert.match(out, /tsc exit: 0\r\n\n\[exit 0\]$/)
})

test('a real native error keeps its message without the PowerShell decoration', () => {
  const out = tidyShellOutput(
    'git : error: No valid patches in input (allow with "--allow-empty")\r\n' +
      'At line:2 char:379\r\n' +
      '+ ... tion .test-out/pr-guide; git apply --3way ../guide.patch 2>&1; git st ...\r\n' +
      '+                              ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\r\n' +
      '    + CategoryInfo          : NotSpecified: (error: No valid...--allow-empty"):String) [], RemoteException\r\n' +
      '    + FullyQualifiedErrorId : NativeCommandError\r\n' +
      ' \r\n' +
      'M  src/main.ts\n',
  )
  assert.equal(out, 'error: No valid patches in input (allow with "--allow-empty")\nM  src/main.ts\n')
})

test('a single line-ending warning and ordinary output are left alone', () => {
  const one =
    "warning: in the working copy of 'a.ts', LF will be replaced by CRLF the next time Git touches it\nok\n"
  assert.equal(tidyShellOutput(one), one)
  const plain = 'Get-Item : Cannot find path\nAt line:1 char:1\n+ Get-Item x\n'
  assert.equal(tidyShellOutput(plain), plain)
})

test('a warning PowerShell wrapped mid-sentence still collapses', () => {
  const out = tidyShellOutput(
    "warning: in the working copy of 'a.js', LF will be replaced by CRLF the next time Git \r\ntouches it\r\n" +
      "warning: in the working copy of 'b.js', LF will be replaced by CRLF the next time Git touches it\n",
  )
  assert.equal(out, 'git: 2 files: "LF will be replaced by CRLF" (line-ending warnings, harmless)\n')
})
