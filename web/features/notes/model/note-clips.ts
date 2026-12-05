import {
  createNote,
  getNote,
  listNotes,
  noteRequest,
  saveNote,
} from '@/lib/notes-api'
import { notifyCoWriterChanged } from '@/lib/co-writer-events'
import type { FavoriteSnapshot } from '@/lib/favorite-content'

export interface NoteClipTarget {
  id: string
  title: string
}

export interface AddNoteClipOptions {
  /** The page that receives the clip; a new page is created when empty. */
  noteId?: string
  title: string
  markdown: string
  sourceUrl?: string
  sourceId?: string
  favorite?: FavoriteSnapshot
}

/** The pages a clip can land in. */
export async function listNoteTargets(): Promise<NoteClipTarget[]> {
  const result = await listNotes()
  return result.documents
}

/**
 * A short label for a clip: the passage's own first line.
 *
 * A table opens with its header row; its cells name the passage better than
 * a row of pipes.
 */
export function clipLabel(text: string): string {
  const label = tableLabel(text) ?? (text.trim().split(/\n+/)[0] || '').trim()
  if (!label) return ''
  return label.length > 48 ? `${label.slice(0, 48)}…` : label
}

function tableLabel(text: string): string | null {
  const lines = text.trim().split(/\n+/)
  if (!lines[0]?.trim().startsWith('|')) return null
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|')) break
    const cells = trimmed
      .slice(1, trimmed.endsWith('|') ? -1 : undefined)
      .split('|')
      .map(cell => cell.trim())
      .filter(cell => cell.length && !/^:?-+:?$/.test(cell))
    if (cells.length) return cells.join(' · ')
  }
  return null
}

/**
 * Append a clip to a page, creating the page when no target was chosen.
 *
 * A page written before the block editor existed still holds its body as
 * markdown; it is converted to blocks once, so the clip lands in a page the
 * editor can show. Returns the id of the page that received the clip.
 */
export async function addNoteClip(options: AddNoteClipOptions): Promise<string> {
  const { title, markdown, sourceUrl = '', sourceId = '', favorite } = options
  let id = options.noteId || ''
  if (!id) {
    const created = await createNote(title)
    id = created.id
  }
  const page = await getNote(id)
  if (page.blocks === null && page.content.trim()) {
    const { parseLegacyNoteContent } = await import('../components/NoteEditor')
    await saveNote(id, {
      blocks: parseLegacyNoteContent(page.content),
      expected_revision: page.revision,
    })
  }
  await noteRequest(`/${id}/clips`, {
    title,
    markdown,
    source_url: sourceUrl,
    source_id: sourceId,
    favorite_type: favorite?.type || '',
    summary: favorite?.summary || '',
    favorite_metadata: favorite?.metadata || {},
  })
  notifyCoWriterChanged()
  return id
}
