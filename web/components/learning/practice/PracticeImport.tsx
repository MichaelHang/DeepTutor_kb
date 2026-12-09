"use client";

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Download, FileSpreadsheet, Loader2, Pencil, X } from "lucide-react";
import {
  commitPracticeImport,
  downloadPracticeTemplate,
  isPracticeImportFile,
  previewPracticeImport,
  PRACTICE_IMPORT_EXTENSIONS,
  type ImportPreview,
} from "@/lib/practice-api";
import QuestionEditorDialog from "@/components/space/question-bank/QuestionEditorDialog";
import OptionLayoutMenu from "@/components/space/question-bank/OptionLayoutMenu";
import MarkdownRenderer from "@/components/common/MarkdownRenderer";
import { optionLayoutGrid, practiceMarkdown } from "@/lib/practice-content";
import type { OptionLayout } from "@/lib/notebook-api";
import { draftFromPreview, draftToRow, type QuestionDraft } from "@/lib/question-draft";

/**
 * One question in the import preview.
 *
 * The preview is a look at what will land, so it shows the question the way
 * the bank will show it: formulas typeset, options in the layout the
 * question asks for. What the editor opens with is the raw source — what
 * you read is what you edit.
 */
function PreviewQuestion({
  question,
  onEdit,
  onLayout,
}: {
  question: QuestionDraft;
  onEdit: () => void;
  onLayout: (layout: OptionLayout) => void;
}) {
  const { t } = useTranslation();
  const options = Object.entries(question.options || {});
  return (
    <li className="flex items-start gap-3 py-3 text-sm">
      <div className="min-w-0 flex-1 space-y-2">
        <MarkdownRenderer
          learningTextSize={16}
          content={practiceMarkdown(question.question)}
          variant="prose"
          className="text-[14px] leading-relaxed [overflow-wrap:anywhere] [&_pre]:max-w-full [&_pre]:overflow-x-auto"
          allowHtml={false}
        />
        {options.length > 0 && (
          <div className={`grid gap-1.5 ${optionLayoutGrid(question.option_layout)}`}>
            {options.map(([key, text]) => (
              <div
                key={key}
                className="flex items-start gap-2.5 rounded-lg bg-[var(--muted)]/30 px-3 py-1.5 text-[13px]"
              >
                <span className="mt-px shrink-0 font-semibold text-[var(--muted-foreground)]">
                  {key}.
                </span>
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <MarkdownRenderer
                    learningTextSize={16}
                    content={practiceMarkdown(text)}
                    variant="compact"
                    className="font-sans text-[13px] [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_p]:my-0"
                    allowHtml={false}
                  />
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span className="shrink-0">{t("Correct answer")}:</span>
          {question.correct_answer && (
            <MarkdownRenderer
              learningTextSize={16}
              content={practiceMarkdown(question.correct_answer)}
              variant="compact"
              className="font-sans text-[13px] text-foreground [&_p]:my-0"
              allowHtml={false}
            />
          )}
          {question.source_title && (
            <span className="truncate">· {question.source_title}</span>
          )}
          {question.tags?.length ? (
            <span className="truncate">· {question.tags.join(" / ")}</span>
          ) : null}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-center gap-0.5">
        {options.length > 0 && (
          <OptionLayoutMenu layout={question.option_layout} onPick={onLayout} />
        )}
        <button
          type="button"
          onClick={onEdit}
          aria-label={t("Edit question")}
          title={t("Edit question")}
          className="mt-0.5 shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Pencil size={14} />
        </button>
      </div>
    </li>
  );
}

export function PracticeImport({
  onClose,
  onImported,
  initialTarget,
}: {
  onClose: () => void;
  onImported: (message: string) => void;
  initialTarget: "bank" | "mistakes";
}) {
  const { t } = useTranslation();
  const [target, setTarget] = useState(initialTarget);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const skippedSheets = preview?.skipped_sheets ?? [];
  // The questions as they stand now — the learner may have corrected one.
  const [questions, setQuestions] = useState<QuestionDraft[]>([]);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [commitErrors, setCommitErrors] = useState<{ row: number; message: string }[]>([]);
  const [filename, setFilename] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState("");
  async function select(file?: File) {
    if (!file || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setPreview(null);
    setQuestions([]);
    setCommitErrors([]);
    setFilename(file.name);
    try {
      if (!isPracticeImportFile(file.name)) {
        throw new Error(
          t("Unsupported file type: {{type}}. Supported formats: {{formats}}", {
            type: file.name.slice(file.name.lastIndexOf(".")) || file.name,
            formats: PRACTICE_IMPORT_EXTENSIONS.join(", "),
          }),
        );
      }
      const next = await previewPracticeImport(file, target);
      setPreview(next);
      setQuestions((next.questions ?? []).map(draftFromPreview));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function commit() {
    if (!preview?.token || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setCommitErrors([]);
    try {
      const result = await commitPracticeImport(
        preview.token,
        // An empty list would import nothing; the preview is the truth until
        // the learner has actually corrected a question.
        questions.length ? questions.map(draftToRow) : undefined,
      );
      setCommitErrors(result.errors ?? []);
      onImported(t("Imported {{created}} questions; skipped {{duplicates}} duplicates.", result));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section
      aria-labelledby="practice-import-title"
      className="mb-6 rounded-2xl border border-border bg-card p-5 sm:p-6"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="practice-import-title" className="flex items-center gap-2 text-base font-semibold">
          <FileSpreadsheet size={18} />
          {t("Import questions")}
        </h2>
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          aria-label={t("Close import")}
          className="rounded-lg p-2 hover:bg-muted disabled:opacity-50"
        >
          <X size={17} />
        </button>
      </div>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        {t(
          "Import XLSX, CSV, TSV, JSON, Markdown or ZIP. Up to 500 questions. 5 MB for spreadsheets, 25 MB for Markdown and ZIP. XLSX uses the active sheet. Chinese and English column names are supported.",
        )}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm">
          {t("Import into")}
          <select
            value={target}
            disabled={busy}
            onChange={event => {
              setTarget(event.target.value as typeof target);
              setPreview(null);
              setFilename("");
            }}
            className="rounded-lg border border-border bg-background p-2"
          >
            <option value="bank">{t("Question Bank")}</option>
            <option value="mistakes">{t("Mistakes")}</option>
          </select>
        </label>
        {(["xlsx", "csv"] as const).map(format => (
          <button
            key={format}
            type="button"
            onClick={() => {
              void downloadPracticeTemplate(format).catch(err => setError(String(err)));
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted"
          >
            <Download size={14} />
            {t("Download {{format}} template", { format: format.toUpperCase() })}
          </button>
        ))}
      </div>
      <label className="mt-4 block rounded-xl border border-dashed border-border bg-muted/20 p-5 text-sm">
        <span className="mb-2 block font-medium">{t("Choose a question file")}</span>
        <input
          key={target}
          type="file"
          // No `accept` here on purpose: the native picker filters by file
          // kind, and a file it decides not to show cannot be picked at all —
          // the learner gets no way forward. Every file is offered here and
          // `select()` refuses the ones the importer cannot read.
          disabled={busy}
          onChange={event => {
            void select(event.target.files?.[0]);
            event.target.value = "";
          }}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary/10 file:px-3 file:py-2 file:text-primary"
        />
        <span className="mt-2 block text-xs text-muted-foreground">
          {t("Supported formats: {{formats}}", {
            formats: PRACTICE_IMPORT_EXTENSIONS.join(", "),
          })}
        </span>
        <span className="mt-1 block text-xs text-muted-foreground">
          {t(
            "Question and answer are required. Use tags to organize imported questions. Review the preview before saving.",
          )}
        </span>
        <span className="mt-1 block text-xs text-muted-foreground">
          {t(
            "Markdown papers use tagged blocks such as [题目], [选项] and [答案]. A ZIP may bundle the Markdown file and its images.",
          )}
        </span>
      </label>
      {busy && (
        <p role="status" className="mt-3 flex items-center gap-2 text-sm">
          <Loader2 size={16} className="animate-spin" />
          {t("Processing…")}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {preview && (
        <div className="mt-4 space-y-3">
          <p className="break-all text-sm font-medium">
            {filename} ·{" "}
            {t("{{valid}} of {{total}} rows are valid", {
              valid: preview.valid,
              total: preview.total,
            })}
          </p>
          {preview.errors.length > 0 || skippedSheets.length > 0 || commitErrors.length > 0 ? (
            <div
              role="status"
              className="max-h-40 overflow-auto rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground"
            >
              <p className="mb-2 font-medium text-foreground">{t("Skipped")}</p>
              {skippedSheets.map(name => (
                <p key={`sheet-${name}`}>{t("Sheet {{name}}", { name })}</p>
              ))}
              {preview.errors.map(error => (
                <p key={`${error.sheet || ""}-${error.row}`}>
                  {t("Row {{row}}", { row: error.row })}
                  {error.sheet ? ` · ${error.sheet}` : null}: {error.message}
                </p>
              ))}
              {commitErrors.map(error => (
                <p key={`commit-${error.row}`}>
                  {t("Row {{row}}", { row: error.row })}: {error.message}
                </p>
              ))}
            </div>
          ) : null}
          <ol className="divide-y divide-border rounded-lg border border-border px-3">
            {questions.map((question, index) => (
              <PreviewQuestion
                key={question.question_id || index}
                question={question}
                onEdit={() => setEditingIndex(index)}
                onLayout={layout =>
                  setQuestions(prev =>
                    prev.map((item, i) =>
                      i === index ? { ...item, option_layout: layout } : item,
                    ),
                  )
                }
              />
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">
            {t(
              "Existing questions are kept. Identical imports are skipped and their tags are combined.",
            )}
          </p>
          <button
            type="button"
            disabled={busy || !preview.token}
            onClick={() => void commit()}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-40"
          >
            {t("Confirm import")}
          </button>
        </div>
      )}
      <QuestionEditorDialog
        open={editingIndex !== null}
        draft={editingIndex === null ? null : (questions[editingIndex] ?? null)}
        onClose={() => setEditingIndex(null)}
        onSave={next => {
          if (editingIndex === null) return false;
          setQuestions(prev => prev.map((item, i) => (i === editingIndex ? next : item)));
          return true;
        }}
      />
    </section>
  );
}
