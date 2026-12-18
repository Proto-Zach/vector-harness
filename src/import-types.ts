export type ImportProvider = 'claude' | 'codex'
export type ImportedLine = { role: 'user' | 'agent'; text: string; at: number }
export type SourceChat = { key: string; title: string; at: number; read: () => Promise<ImportedLine[]> }
export type SourceProject = {
  provider: ImportProvider
  name: string
  root?: string
  key: string
  instructions?: () => Promise<string>
  chats: SourceChat[]
  documents?: { name: string; text: string }[]
}
export type ImportPreview = {
  id: string
  provider: ImportProvider
  name: string
  root?: string
  existing?: string
  instructions: boolean
  documents?: number
  chats: { id: string; title: string; at: number; imported: boolean }[]
}
export type ImportScan = { id: string; projects: ImportPreview[]; warnings: string[] }
export type ImportItem = { id: string; instructions: boolean; chats: string[]; documents?: boolean }
export type ImportResult = {
  projectId: string
  created: number
  updated: number
  chats: number
  skipped: number
  warnings: string[]
  documents?: number
}
