'use client'

/**
 * A clipped passage on the page, and the edit that makes it the learner's.
 *
 * The clip keeps the place it came from, so the passage stays an excerpt
 * until the reader changes it. The edit is plain Markdown: correcting a wrong
 * cell or a wrong sentence should feel like correcting a document, not like
 * operating a CMS.
 *
 * The label above it says where the passage was taken from. It is derived
 * from the passage itself, so a selection that starts mid-sentence leaves a
 * fragment there — the label can be renamed, because a note that reads badly
 * is worse than one that took an extra click.
 */

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { Check, Loader2, Pencil, Type, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Tooltip from '@/shared/ui/Tooltip'

const Markdown = dynamic(() => import('@/components/common/MarkdownRenderer'), { ssr: false })

/** The label is a one-line caption; the backend caps it at the same width. */
const MAX_TITLE = 200

export interface NoteClipPatch {
  /** A new label for the clip. */
  title?: string
  /** A new body for the clip. */
  markdown?: string
}

export interface NoteClipBlockProps {
  title: string
  markdown: string
  sourceUrl: string
  /** Write the edited clip back; resolves once it is stored. */
  onSave: (patch: NoteClipPatch) => Promise<void> | void
}

export default function NoteClipBlock({ title, markdown, sourceUrl, onSave }: NoteClipBlockProps) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(markdown)
  const [saving, setSaving] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [titleDraft, setTitleDraft] = useState(title)
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  // A rename is finished once: the blur that follows Enter or Escape must
  // not save a second time.
  const renameDone = useRef(false)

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

  // A rename that never started must not carry a stale draft into the input.
  useEffect(() => {
    if (!renaming) setTitleDraft(title)
  }, [title, renaming])

  useEffect(() => {
    if (!renaming) return
    const node = titleInputRef.current
    if (!node) return
    node.focus()
    node.select()
  }, [renaming])

  const commit = async () => {
    if (saving) return
    setSaving(true)
    try {
      await onSave({ markdown: draft })
      setEditing(false)
    } finally {
      setSaving(false)
    }
  }

  const cancel = () => {
    setDraft(markdown)
    setEditing(false)
  }

  const startRename = () => {
    renameDone.current = false
    setTitleDraft(title)
    setRenaming(true)
  }

  const commitTitle = async () => {
    if (!renaming || renameDone.current) return
    renameDone.current = true
    const next = titleDraft.trim().slice(0, MAX_TITLE)
    setRenaming(false)
    if (next === title) return
    await onSave({ title: next })
  }

  const cancelRename = () => {
    renameDone.current = true
    setTitleDraft(title)
    setRenaming(false)
  }

  return (
    <div className="dt-note-clip" contentEditable={false}>
      <details open>
        <summary>
          {renaming ? (
            <input
              ref={titleInputRef}
              className="dt-note-clip-title-input"
              value={titleDraft}
              aria-label={t('Title')}
              maxLength={MAX_TITLE}
              // The summary row folds the card; typing in it must not.
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
              }}
              onChange={event => setTitleDraft(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void commitTitle()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelRename()
                }
              }}
              onBlur={() => void commitTitle()}
            />
          ) : (
            <span className="dt-note-clip-title">{title || t('Excerpt')}</span>
          )}
          <Tooltip label={t('Title')}>
            <button
              type="button"
              className="dt-note-clip-edit"
              aria-label={t('Title')}
              // The summary folds the card away; the button must not.
              onClick={event => {
                event.preventDefault()
                event.stopPropagation()
                startRename()
              }}
            >
              <Type size={13} strokeWidth={1.8} aria-hidden="true" />
            </button>
          </Tooltip>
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
