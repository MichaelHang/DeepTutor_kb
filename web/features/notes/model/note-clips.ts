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
 *
 * The label is read as a caption, so it is trimmed of the parts that say
 * nothing about the passage: an assistant's opener ("好的，…") and the
 * punctuation a mid-sentence selection carries at both ends. What is left is
 * still a fragment when the selection started mid-sentence — which is why the
 * label can be renamed on the page.
 */
export function clipLabel(text: string): string {
  const raw = tableLabel(text) ?? (text.trim().split(/\n+/)[0] || '').trim()
  if (!raw) return ''
  const label = raw
    .replace(OPENER_ALWAYS, '')
    .replace(OPENER_AFTER_COMMA, '')
    .replace(OPENER_LATIN, '')
    .replace(EDGE, '')
  if (!label) return ''
  return label.length > 48 ? `${label.slice(0, 48)}…` : label
}

/** Openers that read as an opener even without punctuation after them. */
const OPENER_ALWAYS = /^(?:好的|当然可以|当然没问题|以下是|以下为)[，,：:、。！!]?\s*/
/** Openers that only read as an opener when a comma follows them. */
const OPENER_AFTER_COMMA =
  /^(?:当然|没问题|下面(?:是|为|给)?|我来(?:为|先)?|我将(?:为|先)?|首先|让我们|简单来说|总结一下)[，,：:]\s*/
/** The same, for an answer that opens in English. */
const OPENER_LATIN = /^(?:sure|certainly|of course|okay|ok)\b[.,!\s]*/i
/** Punctuation a mid-sentence selection carries at both of its ends. */
const EDGE = /^[\s，,。、；;：:！!？?…—–•·「『]+|[\s，,。、；;：:！!？?…]+$/g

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
