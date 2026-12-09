"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, LayoutGrid, Loader2 } from "lucide-react";
import { notify } from "@/lib/notifications";
import { OPTION_LAYOUTS, type OptionLayout } from "@/lib/notebook-api";
import { optionLayoutOf } from "@/lib/practice-content";
import Tooltip from "@/shared/ui/Tooltip";

interface OptionLayoutMenuProps {
  /** The layout this question is on now. */
  layout: string | undefined;
  disabled?: boolean;
  /** Resolve `false` to say the write failed and the menu should stay put. */
  onPick: (layout: OptionLayout) => Promise<boolean | void> | boolean | void;
}

/**
 * How the options of one choice question are laid out.
 *
 * A question carries its own choice, because one paper may want its short
 * answers in a row and its long ones on their own lines. One per row is the
 * default; the other two are a click away.
 */
export default function OptionLayoutMenu({
  layout,
  disabled = false,
  onPick,
}: OptionLayoutMenuProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const current = optionLayoutOf(layout);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const run = useCallback(
    async (next: OptionLayout) => {
      setBusy(true);
      try {
        return (await onPick(next)) !== false;
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), { tone: "error" });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [onPick],
  );

  const LABELS: Record<OptionLayout, string> = {
    "1col": t("One per row"),
    "2col": t("Two per row"),
    "4col": t("Four per row"),
  };

  return (
    <div ref={rootRef} className="relative">
      <Tooltip label={t("Option layout")} suppressed={open}>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setOpen(v => !v)}
          aria-label={t("Option layout")}
          aria-expanded={open}
          className={`rounded-lg p-1.5 transition-colors disabled:opacity-40 ${
            open
              ? "bg-[var(--muted)]/60 text-[var(--primary)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--muted)]/60 hover:text-[var(--foreground)]"
          }`}
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>
      </Tooltip>

      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-44 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--card)] shadow-lg">
          {OPTION_LAYOUTS.map(next => (
            <button
              key={next}
              type="button"
              disabled={busy}
              onClick={() =>
                void run(next).then(ok => {
                  if (ok) setOpen(false);
                })
              }
              className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]/70 disabled:opacity-50"
            >
              <span className="min-w-0 flex-1 truncate">{LABELS[next]}</span>
              {next === current ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
              ) : busy ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--muted-foreground)]" />
              ) : null}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
