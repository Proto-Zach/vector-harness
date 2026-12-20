// LaTeX completions for the editor: commands after a backslash, environment
// names in \begin{...}, labels in \ref{...}, bibliography keys in \cite{...}
// and project files in \input{...} and \includegraphics{...}.

import {
  snippetCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
} from '@codemirror/autocomplete'

export type RefSource = { labels: string[]; cites: string[]; files: string[] }

const COMMANDS: [string][] = [
  ['section{${}}'],
  ['subsection{${}}'],
  ['subsubsection{${}}'],
  ['paragraph{${}}'],
  ['chapter{${}}'],
  ['part{${}}'],
  ['section*{${}}'],
  ['subsection*{${}}'],
  ['label{${}}'],
  ['ref{${}}'],
  ['eqref{${}}'],
  ['pageref{${}}'],
  ['autoref{${}}'],
  ['cref{${}}'],
  ['Cref{${}}'],
  ['cite{${}}'],
  ['citep{${}}'],
  ['citet{${}}'],
  ['parencite{${}}'],
  ['textcite{${}}'],
  ['footcite{${}}'],
  ['textbf{${}}'],
  ['textit{${}}'],
  ['emph{${}}'],
  ['underline{${}}'],
  ['texttt{${}}'],
  ['textsc{${}}'],
  ['textsf{${}}'],
  ['footnote{${}}'],
  ['url{${}}'],
  ['href{${url}}{${text}}'],
  ['caption{${}}'],
  ['centering'],
  ['includegraphics[width=${0.8}\\linewidth]{${}}'],
  ['input{${}}'],
  ['include{${}}'],
  ['usepackage{${}}'],
  ['usepackage[${}]{${}}'],
  ['documentclass{${article}}'],
  ['newcommand{\\${name}}{${}}'],
  ['renewcommand{\\${name}}{${}}'],
  ['DeclareMathOperator{\\${name}}{${}}'],
  ['title{${}}'],
  ['author{${}}'],
  ['date{${\\today}}'],
  ['maketitle'],
  ['tableofcontents'],
  ['listoffigures'],
  ['listoftables'],
  ['bibliography{${}}'],
  ['bibliographystyle{${plain}}'],
  ['addbibresource{${}}'],
  ['printbibliography'],
  ['item'],
  ['item[${}] '],
  ['newpage'],
  ['clearpage'],
  ['noindent'],
  ['vspace{${}}'],
  ['hspace{${}}'],
  ['today'],
  ['LaTeX'],
  ['TeX'],
  ['frac{${}}{${}}'],
  ['dfrac{${}}{${}}'],
  ['sqrt{${}}'],
  ['sum_{${}}^{${}}'],
  ['prod_{${}}^{${}}'],
  ['int_{${}}^{${}}'],
  ['lim_{${}}'],
  ['infty'],
  ['partial'],
  ['nabla'],
  ['cdot'],
  ['cdots'],
  ['ldots'],
  ['times'],
  ['pm'],
  ['leq'],
  ['geq'],
  ['neq'],
  ['approx'],
  ['equiv'],
  ['sim'],
  ['propto'],
  ['in'],
  ['notin'],
  ['subset'],
  ['subseteq'],
  ['cup'],
  ['cap'],
  ['forall'],
  ['exists'],
  ['rightarrow'],
  ['Rightarrow'],
  ['leftarrow'],
  ['Leftarrow'],
  ['leftrightarrow'],
  ['iff'],
  ['mapsto'],
  ['to'],
  ['alpha'],
  ['beta'],
  ['gamma'],
  ['delta'],
  ['epsilon'],
  ['varepsilon'],
  ['zeta'],
  ['eta'],
  ['theta'],
  ['lambda'],
  ['mu'],
  ['nu'],
  ['xi'],
  ['pi'],
  ['rho'],
  ['sigma'],
  ['tau'],
  ['phi'],
  ['varphi'],
  ['chi'],
  ['psi'],
  ['omega'],
  ['Gamma'],
  ['Delta'],
  ['Theta'],
  ['Lambda'],
  ['Pi'],
  ['Sigma'],
  ['Phi'],
  ['Psi'],
  ['Omega'],
  ['mathbb{${}}'],
  ['mathcal{${}}'],
  ['mathbf{${}}'],
  ['mathrm{${}}'],
  ['mathit{${}}'],
  ['operatorname{${}}'],
  ['text{${}}'],
  ['left( ${} \\right)'],
  ['left[ ${} \\right]'],
  ['hat{${}}'],
  ['bar{${}}'],
  ['vec{${}}'],
  ['dot{${}}'],
  ['tilde{${}}'],
  ['overline{${}}'],
  ['underbrace{${}}_{${}}'],
  ['hline'],
  ['toprule'],
  ['midrule'],
  ['bottomrule'],
  ['multicolumn{${}}{${c}}{${}}'],
  ['textwidth'],
  ['linewidth'],
]

const ENVIRONMENTS = [
  'document',
  'abstract',
  'figure',
  'figure*',
  'table',
  'table*',
  'tabular',
  'center',
  'itemize',
  'enumerate',
  'description',
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'gather*',
  'multline',
  'split',
  'cases',
  'matrix',
  'pmatrix',
  'bmatrix',
  'verbatim',
  'quote',
  'quotation',
  'minipage',
  'theorem',
  'lemma',
  'proof',
  'definition',
  'corollary',
  'remark',
  'example',
  'frame',
  'columns',
  'column',
  'block',
  'thebibliography',
  'tikzpicture',
  'lstlisting',
  'minted',
  'subfigure',
  'appendix',
]

const commandOptions: Completion[] = COMMANDS.map(([snippet]) => {
  const label = '\\' + snippet.replace(/\$\{([^}]*)\}/g, (_, name) => name || '…')
  return snippet.includes('${')
    ? snippetCompletion('\\' + snippet, { label, type: 'function' })
    : { label: '\\' + snippet, type: 'keyword' }
})

const environmentOptions: Completion[] = ENVIRONMENTS.map((env) => ({ label: env, type: 'type' }))

// A snippet that writes \begin{env} ... \end{env} when "\begin" is chosen.
const beginSnippets: Completion[] = ENVIRONMENTS.slice(0, 24).map((env) =>
  snippetCompletion(`\\begin{${env}}\n\t\${}\n\\end{${env}}`, { label: `\\begin{${env}}`, type: 'class' }),
)

export function latexCompletions(refs: () => RefSource) {
  return (context: CompletionContext): CompletionResult | null => {
    // Inside an argument: \ref{..., \cite{a,..., \begin{..., \input{...
    const arg = context.matchBefore(/\\([a-zA-Z]+\*?)(\[[^\]]*\])?\{([^{}]*)$/)
    if (arg) {
      const m = /\\([a-zA-Z]+\*?)(?:\[[^\]]*\])?\{([^{}]*)$/.exec(arg.text)!
      const cmd = m[1]
      const typed = m[2]
      const lastComma = typed.lastIndexOf(',')
      const from = arg.to - typed.length + (lastComma + 1)
      let options: Completion[] = []
      if (cmd === 'begin' || cmd === 'end') options = environmentOptions
      else if (/^(ref|eqref|pageref|autoref|cref|Cref|vref|nameref)$/.test(cmd))
        options = refs().labels.map((label) => ({ label, type: 'variable' }))
      else if (/cite/i.test(cmd)) options = refs().cites.map((label) => ({ label, type: 'constant' }))
      else if (/^(input|include|subfile)$/.test(cmd))
        options = refs()
          .files.filter((f) => /\.tex$/i.test(f))
          .map((f) => ({ label: f.replace(/\.tex$/i, ''), type: 'text' }))
      else if (cmd === 'includegraphics')
        options = refs()
          .files.filter((f) => /\.(pdf|png|jpe?g|eps|svg)$/i.test(f))
          .map((f) => ({ label: f, type: 'text' }))
      else if (/^(bibliography|addbibresource)$/.test(cmd))
        options = refs()
          .files.filter((f) => /\.bib$/i.test(f))
          .map((f) => ({ label: cmd === 'bibliography' ? f.replace(/\.bib$/i, '') : f, type: 'text' }))
      if (!options.length) return null
      return { from, options, validFor: /^[^,{}]*$/ }
    }
    const word = context.matchBefore(/\\[a-zA-Z]*\*?$/)
    if (!word || (word.from === word.to && !context.explicit)) return null
    return { from: word.from, options: [...beginSnippets, ...commandOptions], validFor: /^\\[a-zA-Z]*\*?$/ }
  }
}
