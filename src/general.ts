// Instructions for every project, and the git commands an agent may run on
// its own so the user never has to manage version control.

// Used until the user saves their own general instructions.
export const defaultGeneral = `Git: manage version control for the user. Never ask them to run git or remind them to commit.
- Before changing files in a project folder, run git status. If the folder is not a repository, run git init, add a .gitignore that fits the project (dependencies, build output, logs, .env and other secrets, OS files) and commit what is there as "Initial commit".
- Commit after each working change with a short message that says what changed and why. Never end a turn with your changes uncommitted.
- Use a branch named after the task for large, risky or experimental work. Merge it into the main branch once it works, then delete it.
- Never commit secrets, credentials, large binaries or generated build output. Stage files by name rather than everything when unrelated files are present.
- If the user has uncommitted work of their own, commit it separately first with a message that describes it, so your changes stay apart.
- Never force push, reset --hard, rebase shared history or delete unmerged branches. Push only when a remote is already set up and the user has asked for pushing.
- Resolve merge conflicts yourself when the intent is clear. Otherwise stop and explain in plain words.
- End your answer with one line naming the branch and commit you made.

Files: keep project folders organized.
- Follow the structure the project already has. Otherwise group files by purpose, such as src, docs, assets, scripts, data and notes. Keep only README, licence and config files in the top folder.
- Name files clearly in lowercase with hyphens. Never make copies such as final2, new or old; git keeps the history.
- Put scratch and temporary files in a tmp folder listed in .gitignore, and delete them when done.
- Move or rename files with git mv and update every reference.
- When the layout changes, update the README so it says what lives where.`

// Local git commands that an agent in Auto may run without asking, in a
// trusted project folder. Each only records or reads history: nothing here
// discards work, rewrites published history or reaches another machine.
const gitSafe = new Set([
  'status',
  'log',
  'diff',
  'show',
  'branch',
  'add',
  'commit',
  'init',
  'switch',
  'checkout',
  'mv',
  'stash',
  'merge',
  'tag',
  'restore',
  'rev-parse',
  'ls-files',
  'remote',
])
// Flags that discard work, run other programs or write outside the repository.
const gitRisky =
  /^(?:-f|--force\S*|-D|-d|--delete|--hard|-x|--exec\S*|--upload-pack\S*|--receive-pack\S*|--output\S*|-o|--git-dir\S*|--work-tree\S*|--amend|--no-verify|-B|--orphan|--discard-changes|--merge|--ours|--theirs|--worktree|-W|--source\S*)$/
export function autoGit(cmd: string) {
  // No chaining, redirection, variables or subexpressions in PowerShell.
  // Quoted text is literal, except $ and backtick inside double quotes.
  const bare = cmd.replace(/'[^'\r\n]*'|"[^"$`\r\n]*"/g, '""')
  if (/[;&|<>`$\r\n(){}'"]/.test(bare.replace(/""/g, ''))) return false
  const words = cmd.trim().match(/"[^"]*"|'[^']*'|\S+/g) || []
  if (words[0]?.toLowerCase() !== 'git' || !gitSafe.has(words[1] || '')) return false
  const sub = words[1]
  // PowerShell strips the quotes, so a quoted flag is still a flag. Only a
  // commit message is free text.
  const args = words.slice(2).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'))
  const flags = args.filter((w, i) => !/^(?:-m|--message)$/.test(args[i - 1] || ''))
  // branch -d refuses to delete a branch that is not merged.
  if (flags.some((w) => gitRisky.test(w) && !(sub === 'branch' && w === '-d'))) return false
  // checkout and restore can throw away edits: only branch creation and unstaging.
  if (sub === 'checkout') return args[0] === '-b' && args.length <= 3
  if (sub === 'restore') return args[0] === '--staged'
  // stash may save work but not drop or apply it; remote may only be listed.
  if (sub === 'stash') return args.length === 0 || args[0] === 'push' || args[0] === 'list'
  if (sub === 'remote') return args.every((w) => w === '-v')
  return true
}
