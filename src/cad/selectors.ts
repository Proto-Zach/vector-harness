// CadQuery-style selectors for edges and faces (">Z", "|Z and >X", "%CIRCLE").
// Agents already know this syntax from CadQuery, and it reads well in a
// timeline. Pure: the kernel describes each edge or face as an Entity and this
// module picks indices.

export type Vec = [number, number, number]
export type Entity = {
  center: Vec
  // Geometry type from OCCT: LINE, CIRCLE, ... for edges; PLANE, CYLINDRE, ... for faces.
  geom: string
  // Edges: unit direction of a straight edge. Faces: unit normal of a planar face.
  dir?: Vec
}

const axes: Record<string, Vec> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] }
const geomAlias: Record<string, string> = { CYLINDER: 'CYLINDRE' }
const tol = 1e-4
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]

type Node =
  | { op: 'and' | 'or'; a: Node; b: Node }
  | { op: 'not'; a: Node }
  | { op: 'all' }
  | { op: '>' | '<' | '|' | '#' | '+' | '-'; axis: Vec }
  | { op: '%'; geom: string }

function tokenize(src: string) {
  const out: string[] = []
  const re = /\s*(\(|\)|and\b|or\b|not\b|all\b|[<>|#+-][XYZ]\b|%[A-Z_]+|\S+)/giy
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) && m[1]) out.push(m[1])
  return out
}

export function parseSelector(src: string): Node {
  const tokens = tokenize(src.trim())
  let i = 0
  const fail = (msg: string): never => {
    throw Error(`Selector "${src}": ${msg}`)
  }
  const atom = (): Node => {
    const t = tokens[i++]
    if (t === undefined) return fail('ends early')
    const lower = t.toLowerCase()
    if (t === '(') {
      const n = or()
      if (tokens[i++] !== ')') fail('missing )')
      return n
    }
    if (lower === 'not') return { op: 'not', a: atom() }
    if (lower === 'all') return { op: 'all' }
    const dirm = /^([<>|#+-])([XYZ])$/i.exec(t)
    if (dirm) return { op: dirm[1] as '>', axis: axes[dirm[2].toUpperCase()] }
    if (t[0] === '%') {
      const g = t.slice(1).toUpperCase()
      return { op: '%', geom: geomAlias[g] || g }
    }
    return fail('unknown term ' + t)
  }
  const and = (): Node => {
    let n = atom()
    while (tokens[i]?.toLowerCase() === 'and') (i++, (n = { op: 'and', a: n, b: atom() }))
    return n
  }
  const or = (): Node => {
    let n = and()
    while (tokens[i]?.toLowerCase() === 'or') (i++, (n = { op: 'or', a: n, b: and() }))
    return n
  }
  if (!tokens.length) fail('is empty')
  const n = or()
  if (i < tokens.length) fail('unexpected ' + tokens[i])
  return n
}

function run(n: Node, items: Entity[], pool: number[]): number[] {
  switch (n.op) {
    case 'all':
      return pool
    case 'and': {
      const left = run(n.a, items, pool)
      return run(n.b, items, left)
    }
    case 'or': {
      const s = new Set([...run(n.a, items, pool), ...run(n.b, items, pool)])
      return pool.filter((k) => s.has(k))
    }
    case 'not': {
      const s = new Set(run(n.a, items, pool))
      return pool.filter((k) => !s.has(k))
    }
    case '%':
      return pool.filter((k) => items[k].geom === n.geom)
    case '|':
      return pool.filter((k) => items[k].dir && Math.abs(Math.abs(dot(items[k].dir!, n.axis)) - 1) < tol)
    case '#':
      return pool.filter((k) => items[k].dir && Math.abs(dot(items[k].dir!, n.axis)) < tol)
    case '+':
      return pool.filter((k) => items[k].dir && dot(items[k].dir!, n.axis) > 1 - tol)
    case '-':
      return pool.filter((k) => items[k].dir && dot(items[k].dir!, n.axis) < -1 + tol)
    case '>':
    case '<': {
      if (!pool.length) return pool
      const sign = n.op === '>' ? 1 : -1
      const along = (k: number) => sign * dot(items[k].center, n.axis)
      const best = Math.max(...pool.map(along))
      // Relative tolerance so large parts still group coplanar items.
      const slack = Math.max(tol, Math.abs(best) * 1e-7)
      return pool.filter((k) => along(k) >= best - slack)
    }
  }
}

// Indices of the entities the selector picks, in their original order.
export function select(selector: string, items: Entity[]): number[] {
  const tree = parseSelector(selector)
  return run(
    tree,
    items,
    items.map((_, k) => k),
  )
}
