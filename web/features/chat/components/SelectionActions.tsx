"use client";

/**
 * What a passage selected in a reply can become.
 *
 * Listening plays only the selection. The two conversation actions go to
 * different places: "Add to chat"
 * quotes the passage into the main composer (it rides the next message as an
 * attachment), and "Ask" opens a side chat about it — with Dito unless the
 * learner picks a partner, a partner group, or a connected agent from the
 * menu beside it. Either way the passage arrives as a quote; nothing is sent
 * until the learner writes their question. The notebook action files the
 * passage as a clip on a page of their Co-Writer notebook instead.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ChevronDown,
  FilePlus2,
  MessagesSquare,
  NotebookPen,
  TextQuote,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import ResponderList from "@/components/chat/home/ResponderList";
import { DITO, type SideChatResponder } from "@/lib/side-chat";
import { PlayAudioButton } from "@/components/voice/SpeechButton";
import { notify } from "@/lib/notifications";
import {
  addNoteClip,
  clipLabel,
  listNoteTargets,
  type NoteClipTarget,
} from "@/features/notes/model/note-clips";

export interface SelectionAnchor {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const BAR_WIDTH = 316;
const BAR_HEIGHT = 36;
const MENU_WIDTH = 248;
const MENU_MAX_HEIGHT = 320;
const EDGE = 12;
const GAP = 8;

/** Below the selection's last line, or above it when the bottom is near. */
function place(anchor: SelectionAnchor) {
  const left = Math.max(
    EDGE,
    Math.min(anchor.right - BAR_WIDTH, window.innerWidth - BAR_WIDTH - EDGE),
  );
  const below = anchor.bottom + GAP;
  const fitsBelow =
    below + BAR_HEIGHT + MENU_MAX_HEIGHT <= window.innerHeight - EDGE;
  const top = fitsBelow ? below : Math.max(EDGE, anchor.top - BAR_HEIGHT - GAP);
  return { left, top, menuAbove: !fitsBelow };
}

export default function SelectionActions({
  anchor,
  text,
  agents,
  sourceUrl = "",
  sourceId = "",
  onAddToChat,
  onAsk,
  onDismiss,
}: {
  anchor: SelectionAnchor;
  text: string;
  /** Connected agents (not partners) this account can talk to. */
  agents: { name: string; kind?: string }[];
  /** Where the passage came from, so the clip can link back to it. */
  sourceUrl?: string;
  sourceId?: string;
  onAddToChat: () => void;
  onAsk: (responder: SideChatResponder) => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [noteMenuOpen, setNoteMenuOpen] = useState(false);
  const [notePages, setNotePages] = useState<NoteClipTarget[] | null>(null);
  const [noteSavedId, setNoteSavedId] = useState<string | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState("");
  const [noteMenuLeft, setNoteMenuLeft] = useState(0);
  const noteButtonRef = useRef<HTMLButtonElement | null>(null);
  const { left, top, menuAbove } = place(anchor);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      if (menuOpen) setMenuOpen(false);
      else if (noteMenuOpen) setNoteMenuOpen(false);
      else onDismiss();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [menuOpen, noteMenuOpen, onDismiss]);

  // A new selection is a different passage: the receipt for the last one and
  // the page list it was filed on belong to that passage, not to this one.
  useEffect(() => {
    setNoteSavedId(null);
    setNoteError("");
    setNotePages(null);
    setNoteMenuOpen(false);
  }, [text]);

  // The pages are read when the menu opens: the notebook changes on its own
  // schedule, and a stale list would send a clip to a page that moved.
  useEffect(() => {
    if (!noteMenuOpen || notePages !== null) return;
    let alive = true;
    void listNoteTargets()
      .then((pages) => {
        if (alive) setNotePages(pages);
      })
      .catch((error) => {
        if (alive) setNoteError(String(error));
      });
    return () => {
      alive = false;
    };
  }, [noteMenuOpen, notePages]);

  const saveToNote = useCallback(
    async (noteId: string) => {
      setNoteBusy(true);
      setNoteError("");
      try {
        const id = await addNoteClip({
          noteId,
          title: clipLabel(text) || t('Excerpt'),
          markdown: text,
          sourceUrl,
          sourceId,
        });
        setNoteSavedId(id);
        notify(t("Added to note"), { tone: "success" });
      } catch (error) {
        setNoteError(String(error));
      } finally {
        setNoteBusy(false);
      }
    },
    [t, text, sourceUrl, sourceId],
  );

  const segment =
    "inline-flex h-full items-center gap-1.5 px-2.5 text-[12.5px] font-medium transition-colors hover:bg-[color-mix(in_srgb,var(--background)_14%,transparent)] focus-visible:outline-none focus-visible:bg-[color-mix(in_srgb,var(--background)_18%,transparent)]";

  const menuItem =
    "flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors hover:bg-[var(--secondary)] disabled:opacity-60";

  return (
    <div
      role="toolbar"
      aria-label={t("Selected text")}
      // Keep the selection: a press here must not collapse it before the click.
      onPointerDown={(event) => event.preventDefault()}
      className="fixed z-[45]"
      style={{ left, top, width: BAR_WIDTH }}
    >
      <div
        className="flex items-stretch overflow-hidden rounded-xl bg-[var(--foreground)] text-[var(--background)] shadow-lg"
        style={{ height: BAR_HEIGHT }}
      >
        <PlayAudioButton
          key={text}
          content={text}
          autoPlayFresh={false}
          selection

          className={`${segment} w-10 justify-center`}
        />
        <span aria-hidden="true" className="my-2 w-px bg-[color-mix(in_srgb,var(--background)_22%,transparent)]" />
        <button
          type="button"
          onClick={onAddToChat}
          className={`${segment} flex-1 justify-center`}
        >
          <TextQuote size={14} strokeWidth={1.8} aria-hidden="true" />
          {t("Add to chat")}
        </button>
        <span
          aria-hidden="true"
          className="my-2 w-px bg-[color-mix(in_srgb,var(--background)_22%,transparent)]"
        />
        <button
          type="button"
          ref={noteButtonRef}
          onClick={() => {
            setMenuOpen(false);
            setNoteSavedId(null);
            setNoteError("");
            // Re-read the pages every time the menu opens: a page created a
            // moment ago must be a target, not a missing entry.
            setNotePages(null);
            setNoteMenuLeft(noteButtonRef.current?.offsetLeft ?? 0);
            setNoteMenuOpen((value) => !value);
          }}
          aria-label={t("Add to a note")}
          aria-haspopup="menu"
          aria-expanded={noteMenuOpen}
          className={`${segment} px-1.5`}
        >
          <NotebookPen size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <span
          aria-hidden="true"
          className="my-2 w-px bg-[color-mix(in_srgb,var(--background)_22%,transparent)]"
        />
        <button
          type="button"
          onClick={() => onAsk(DITO)}
          className={`${segment} pr-1.5`}
        >
          <MessagesSquare size={14} strokeWidth={1.8} aria-hidden="true" />
          {t("Ask Dito")}
        </button>
        <button
          type="button"
          aria-label={t("Ask someone else")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((value) => !value)}
          className={`${segment} px-1.5`}
        >
          <ChevronDown
            size={14}
            strokeWidth={1.8}
            aria-hidden="true"
            className={`transition-transform ${menuOpen ? "rotate-180" : ""}`}
          />
        </button>
      </div>

      {menuOpen ? (
        <div
          role="menu"
          className={`absolute right-0 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--popover,var(--card))] p-1 text-[var(--foreground)] shadow-lg ${
            menuAbove ? "bottom-full mb-1.5" : "top-full mt-1.5"
          }`}
          style={{ width: MENU_WIDTH, maxHeight: MENU_MAX_HEIGHT }}
        >
          <ResponderList agents={agents} onPick={onAsk} />
        </div>
      ) : null}

      {noteMenuOpen ? (
        <div
          role="menu"
          aria-label={t("Add to a note")}
          className={`absolute overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--popover,var(--card))] p-1 text-[var(--foreground)] shadow-lg ${
            menuAbove ? "bottom-full mb-1.5" : "top-full mt-1.5"
          }`}
          style={{ left: noteMenuLeft, width: MENU_WIDTH, maxHeight: MENU_MAX_HEIGHT }}
        >
          {noteSavedId ? (
            <div className="px-2.5 py-2 text-[12.5px]">
              <p>{t("Added to note")}</p>
              <Link
                href={`/co-writer/${noteSavedId}`}
                className="mt-1 inline-block text-[var(--primary)] hover:underline"
              >
                {t("Open note")}
              </Link>
            </div>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                disabled={noteBusy}
                onClick={() => void saveToNote("")}
                className={menuItem}
              >
                <FilePlus2 size={14} strokeWidth={1.7} aria-hidden="true" />
                {t("New page")}
              </button>
              {notePages === null ? (
                <p className="px-2.5 py-2 text-[12.5px] opacity-70">{t("Loading…")}</p>
              ) : notePages.length === 0 ? (
                <p className="px-2.5 py-2 text-[12.5px] opacity-70">
                  {t("Your notebook is empty")}
                </p>
              ) : (
                notePages.map((page) => (
                  <button
                    key={page.id}
                    type="button"
                    role="menuitem"
                    disabled={noteBusy}
                    onClick={() => void saveToNote(page.id)}
                    className={menuItem}
                  >
                    <NotebookPen size={14} strokeWidth={1.7} aria-hidden="true" />
                    <span className="truncate">{page.title}</span>
                  </button>
                ))
              )}
            </>
          )}
          {noteError ? (
            <p role="alert" className="px-2.5 py-1.5 text-[12px] text-[var(--destructive)]">
              {noteError}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
