'use client'

/**
 * A clipped passage on the page, and the edit that makes it the learner's.
 *
 * The clip keeps the place it came from, so the passage stays an excerpt
 * until the reader changes it. The edit is plain Markdown: correcting a wrong
 * cell or a wrong sentence should feel like correcting a document, not like
 * operating a CMS. The label above it stays what it was — it says where the
 * passage was taken from.
 */

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { Check, Loader2, Pencil, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Tooltip from '@/shared/ui/Tooltip'

const Markdown = dynamic(() => import('@/components/common/MarkdownRenderer'), { ssr: false })

export interface NoteClipBlockProps {
  title: string
  markdown: string
  sourceUrl: string
  /** Write the edited passage back; resolves once it is stored. */
  onSave: (markdown: string) => Promise<void> | void
}

export default function NoteClipBlock({ title, markdown, sourceUrl, onSave }: NoteClipBlockProps) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(markdown)
  const [saving, setSaving] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!editing) return
    setDraft(markdown)
    const node = textareaRef.current
    if (!node) return
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
    // Grow to fit, so a table does not open as a four-line slot.
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 640)}px`
  }, [editing, markdown])

  const commit = async () => {
    if (saving) return
    setSaving(true)
    try {
      await onSave(draft)
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  const cancel = () => {
    setDraft(markdown)
    setEditing(false)
  }

  return (
    <div className="dt-note-clip" contentEditable={false}>
      <details open>
        <summary>
          <span className="dt-note-clip-title">{title || t('Excerpt')}</span>
          <Tooltip label={t('Edit text')}>
            <button
              type="button"
              className="dt-note-clip-edit"
              aria-label={t('Edit text')}
              // The summary folds the card away; the edit button must not.
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
                setEditing(true)
              }}
            >
              <Pencil size={13} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </Tooltip>
        </summary>
        {editing ? (
          <div className="dt-note-clip-editor">
            <textarea
              ref={textareaRef}
              aria-label={t('Excerpt')}
              value={draft}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancel()
                } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  void commit()
                }
              }}
            />
            <div className="dt-note-clip-editor-foot">
              <span className="dt-note-clip-editor-hint">
                {t('Markdown supported. ⌘/Ctrl + Enter to save, Esc to cancel.')}
              </span>
              <button type="button" onClick={cancel} disabled={saving}>
                <X size={13} strokeWidth={1.8} aria-hidden="true" />
                {t('Cancel')}
              </button>
              <button type="button" onClick={() => void commit()} disabled={saving}>
                {saving ? (
                  <Loader2 size={13} strokeWidth={1.8} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Check size={13} strokeWidth={1.8} aria-hidden="true" />
                )}
                {t('Save')}
              </button>
            </div>
          </div>
        ) : (
          <Markdown content={markdown} />
        )}
      </details>
      {sourceUrl && (
        <a data-note-source href={sourceUrl}>
          {t('Return to source')}
        </a>
      )}
    </div>
  )
}
