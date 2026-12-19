// Which commands may be saved as "always allow". Only commands that read
// state qualify, so a saved grant can't be reused to change anything.
const dangerous =
  /[;&|\r\n><~]|(?:^|\s)(?:sudo|rm|del|erase|rmdir|remove-item|restart\S*|stop\S*|reboot|shutdown|kill\S*|poweroff|format|mkfs\S*|dd|reset|drop|delete|destroy|chmod|chown|install|uninstall|push|deploy|publish|start|reconfig\S*|enable|disable|set-\S+|curl|wget|invoke-\S+|iex|eval|bash|sh|cmd|powershell|pwsh|ssh|scp|run|exec)(?:\s|$)/i
// "Always allow" is offered only for commands that read state. A blocklist
// alone can't be complete in PowerShell, where aliases such as ri
// (Remove-Item) or sc (Set-Content) are short and plentiful, so the first
// word must also be on this list of read-only commands.
const readOnly = new Set([
  'get-childitem',
  'gci',
  'ls',
  'dir',
  'get-content',
  'gc',
  'cat',
  'type',
  'get-item',
  'gi',
  'test-path',
  'get-process',
  'gps',
  'ps',
  'get-service',
  'gsv',
  'get-date',
  'date',
  'get-location',
  'pwd',
  'whoami',
  'hostname',
  'uptime',
  'df',
  'du',
  'free',
  'uname',
  'head',
  'tail',
  'wc',
  'grep',
  'select-string',
  'sls',
  'get-computerinfo',
  'get-volume',
  'get-netipaddress',
  'ipconfig',
  'ping',
  'nslookup',
  'id',
  'env',
  'node',
  'npm',
  'git',
  'systemctl',
  'journalctl',
  'docker',
])
// Tools whose first word is not enough: only these subcommands only read.
const readOnlySub: Record<string, RegExp> = {
  node: /^(?:--version|-v)$/,
  npm: /^(?:ls|list|outdated|view|--version|-v)$/,
  git: /^(?:status|log|diff|show|branch|remote|rev-parse|describe|blame|ls-files)$/,
  systemctl: /^(?:status|is-active|is-enabled|list-units|list-timers)$/,
  journalctl: /^-/,
  docker: /^(?:ps|images|logs|inspect|stats|version)$/,
  env: /^$/,
}
export const canRemember = (cmd: string) => {
  if (dangerous.test(cmd) || !/^[\w\s.:,=/\\@%-]+$/.test(cmd)) return false
  const [first = '', second = ''] = cmd.trim().toLowerCase().split(/\s+/)
  if (!readOnly.has(first)) return false
  return !readOnlySub[first] || readOnlySub[first].test(second)
}
