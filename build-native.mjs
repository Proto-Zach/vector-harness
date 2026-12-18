import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
if (process.platform === 'win32') {
  const dir = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  mkdirSync('out', { recursive: true })
  execFileSync(
    join(dir, 'csc.exe'),
    [
      '/nologo',
      '/target:exe',
      '/out:' + join('out', 'Desktop.exe'),
      '/r:System.Web.Extensions.dll',
      ...['WindowsBase', 'UIAutomationClient', 'UIAutomationTypes'].map(
        (n) => '/r:' + join(dir, 'WPF', n + '.dll'),
      ),
      join('native', 'Desktop.cs'),
    ],
    { stdio: 'inherit' },
  )
}
