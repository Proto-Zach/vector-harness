// The CAD panel: a parametric part editor in Vector's workspace. The part lives
// in a project file (.vcad.json) that people edit here and agents edit through
// the commands in src/cad/commands.ts; both go through one shared session in
// the main process (src/cad/session.ts). Geometry is built there too
// (OpenCascade in a worker thread), so this view stays light and also works in
// the paired web client.

import { lazy } from 'react'
import { Box as BoxIcon } from 'lucide-react'
import type { PanelKind } from '../contract.js'
import { extension } from '../../cad/doc.js'
import { cadCommands } from '../../cad/commands.js'
import type { State } from './panel.js'

const CadPanel = lazy(() => import('./panel.js'))

export const cadPanel: PanelKind<State> = {
  kind: 'cad',
  title: 'CAD',
  icon: BoxIcon,
  description:
    'Parametric 3D part editor (OpenCascade) shared with the person: they click, sketch and drag while you edit, propose and point. Parts are .vcad.json files with parameters and a feature timeline; exports STL, 3MF and STEP.',
  component: CadPanel,
  initial: () => ({ file: null }),
  files: [extension],
  fileState: (file) => ({ file }),
  desktopOnly: false,
  commands: cadCommands,
  mainArgs: (state) => (state.file ? { file: state.file } : {}),
}
export default cadPanel
