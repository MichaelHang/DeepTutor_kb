"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "lucide-react";
import { Dialog } from "@/shared/ui/Dialog";
import { OPTION_LAYOUTS, type OptionLayout } from "@/lib/notebook-api";
import { optionLayoutOf } from "@/lib/practice-content";
import type { QuestionDraft } from "@/lib/question-draft";

const OPTION_LETTERS = "ABCDEFGHIJ";

/** The question types the importer understands. */
const QUESTION_TYPES = [
  { value: "single_choice", label: "Single Choice" },
  { value: "multi_choice", label: "Multiple Select" },
  { value: "true_false", label: "True or False" },
  { value: "fill_blank", label: "Fill in the Blank" },
  { value: "short_answer", label: "Short Answer" },
];

const CHOICE_TYPES = new Set(["single_choice", "multi_choice", "true_false"]);

const DIFFICULTIES = ["easy", "medium", "hard"];

interface QuestionEditorDialogProps {
  open: boolean;
  /** The question being corrected; `null` while nothing is open. */
  draft: QuestionDraft | null;
  onClose: () => void;
  /** Resolve `false` to keep the dialog open (the write failed). */
  onSave: (draft: QuestionDraft) => Promise<boolean | void> | boolean | void;
}

/** Split "A,C" into its keys. */
function answerKeys(value: string): string[] {
  return value
    .split(/[,;，；\s]+/)
    .map(part => part.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * Correct one question.
 *
 * The same dialog serves the import preview and the question bank: in both
 * cases the learner is fixing what the machine read, so both offer the same
 * fields. The question's own text, its options and its answer key are what
 * a paper gets wrong most often; the rest is there because a learner who
 * opens the dialog usually has one more thing to say.
 */
export default function QuestionEditorDialog({
  open,
  draft,
  onClose,
  onSave,
}: QuestionEditorDialogProps) {
  const { t } = useTranslation();
  const [question, setQuestion] = useState("");
  const [questionType, setQuestionType] = useState("short_answer");
  const [options, setOptions] = useState<{ key: string; text: string }[]>([]);
  const [correctAnswer, setCorrectAnswer] = useState("");
  const [explanation, setExplanation] = useState("");
  const [difficulty, setDifficulty] = useState("");
  const [sourceTitle, setSourceTitle] = useState("");
  const [optionLayout, setOptionLayout] = useState<OptionLayout>("1col");
  const [userAnswer, setUserAnswer] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !draft) return;
    setQuestion(draft.question);
    setQuestionType(draft.question_type || "short_answer");
    setOptions(
      Object.entries(draft.options || {}).map(([key, text]) => ({ key, text })),
    );
    setCorrectAnswer(draft.correct_answer);
    setExplanation(draft.explanation);
    setDifficulty(draft.difficulty);
    setSourceTitle(draft.source_title);
    setOptionLayout(optionLayoutOf(draft.option_layout));
    setUserAnswer(draft.user_answer);
    setError("");
  }, [open, draft]);

  const isChoice = CHOICE_TYPES.has(questionType);
  const showOptions = isChoice && questionType !== "true_false";

  // A question may carry a type the importer does not know — a quiz wrote
  // "written" or "coding" — so the current one stays selectable.
  const typeChoices = useMemo(() => {
    const known = QUESTION_TYPES.map(item => item.value);
    return known.includes(questionType)
      ? QUESTION_TYPES
      : [...QUESTION_TYPES, { value: questionType, label: questionType }];
  }, [questionType]);

  function changeType(next: string) {
    const wasChoice = CHOICE_TYPES.has(questionType);
    setQuestionType(next);
    if (next === "true_false") {
      setOptions([
        { key: "T", text: "True" },
        { key: "F", text: "False" },
      ]);
      setCorrectAnswer(prev => (prev.trim().toUpperCase() === "F" ? "F" : "T"));
      return;
    }
    if (!CHOICE_TYPES.has(next)) {
      // A written question has no options to keep.
      setOptions([]);
      return;
    }
    if (!wasChoice) {
      // Entering a choice type: the options start empty and so does the
      // answer, because a free-text answer names no option.
      setOptions(
        OPTION_LETTERS.slice(0, 4).split("").map(key => ({ key, text: "" })),
      );
      setCorrectAnswer("");
    }
  }

  function setOptionText(index: number, text: string) {
    setOptions(prev => prev.map((opt, i) => (i === index ? { ...opt, text } : opt)));
  }

  function addOption() {
    setOptions(prev => {
      const used = new Set(prev.map(opt => opt.key));
      const key = OPTION_LETTERS.split("").find(letter => !used.has(letter));
      if (!key) return prev;
      return [...prev, { key, text: "" }];
    });
  }

  function removeOption(index: number) {
    const removed = options[index];
    setOptions(prev => prev.filter((_, i) => i !== index));
    if (!removed) return;
    // An answer that names a deleted option names nothing.
    setCorrectAnswer(prev =>
      answerKeys(prev)
        .filter(key => key !== removed.key)
        .join(","),
    );
  }

  function pickAnswer(key: string) {
    if (questionType === "multi_choice") {
      setCorrectAnswer(prev => {
        const keys = answerKeys(prev);
        return keys.includes(key)
          ? keys.filter(item => item !== key).join(",")
          : [...keys, key].sort().join(",");
      });
      return;
    }
    setCorrectAnswer(key);
  }

  function validate(next: QuestionDraft): string {
    if (!next.question.trim() || !next.correct_answer.trim())
      return t("Question and answer are required.");
    if (next.question_type === "true_false") {
      if (!["T", "F"].includes(next.correct_answer.trim().toUpperCase()))
        return t("The answer must name existing option keys (multi-choice: A,C)");
      return "";
    }
    if (!showOptions) return "";
    const keys = Object.keys(next.options);
    if (keys.length < 2) return t("Choice questions need at least two options.");
    const answer = answerKeys(next.correct_answer);
    if (!answer.length || answer.some(key => !keys.includes(key)))
      return t("The answer must name existing option keys (multi-choice: A,C)");
    // One answer for one question: a single-choice question cannot carry two.
    if (next.question_type === "single_choice" && answer.length > 1)
      return t("The answer must name existing option keys (multi-choice: A,C)");
    return "";
  }

  async function save() {
    if (!draft) return;
    const next: QuestionDraft = {
      question_id: draft.question_id,
      question,
      question_type: questionType,
      options: Object.fromEntries(
        options
          .filter(opt => opt.text.trim())
          .map(opt => [opt.key, opt.text]),
      ),
      correct_answer: correctAnswer.trim(),
      explanation,
      difficulty,
      source_title: sourceTitle,
      option_layout: optionLayout,
      user_answer: userAnswer,
      tags: draft.tags,
    };
    const problem = validate(next);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    try {
      const ok = (await onSave(next)) !== false;
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const fieldClass =
    "w-full rounded-lg border border-border bg-background px-3 py-2 text-sm outline-none focus:border-primary";
  // A native select draws its own widget and keeps its own height, so the
  // height is set for both to line up next to each other.
  const controlClass = `${fieldClass} h-10`;
  const areaClass = `${fieldClass} resize-y`;
  const labelClass = "mb-1 block text-xs font-medium text-muted-foreground";

  return (
    <Dialog
      open={open}
      title={t("Edit question")}
      onClose={onClose}
      closeLabel={t("Close")}
      busy={busy}
      size="lg"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
          >
            {t("Cancel")}
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy}
            className="rounded-lg bg-primary px-4 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-50"
          >
            {t("Save")}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {error && (
          <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelClass}>{t("Question type")}</span>
            <select
              value={questionType}
              onChange={event => changeType(event.target.value)}
              className={controlClass}
            >
              {typeChoices.map(item => (
                <option key={item.value} value={item.value}>
                  {t(item.label)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={labelClass}>{t("Difficulty")}</span>
            <select
              value={difficulty}
              onChange={event => setDifficulty(event.target.value)}
              className={controlClass}
            >
              <option value="">—</option>
              {DIFFICULTIES.map(level => (
                <option key={level} value={level}>
                  {t(level === "easy" ? "Easy" : level === "medium" ? "Medium" : "Hard")}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block">
          <span className={labelClass}>{t("Question")}</span>
          <textarea
            value={question}
            onChange={event => setQuestion(event.target.value)}
            rows={4}
            className={areaClass}
          />
        </label>

        {showOptions && (
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className={labelClass}>{t("Options")}</span>
              <button
                type="button"
                onClick={addOption}
                disabled={options.length >= OPTION_LETTERS.length}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs hover:bg-muted disabled:opacity-40"
              >
                <Plus size={12} />
                {t("Add option")}
              </button>
            </div>
            <div className="space-y-1.5">
              {options.map((opt, index) => (
                <div key={opt.key} className="flex items-center gap-2">
                  <span className="w-5 shrink-0 text-center text-xs font-semibold text-muted-foreground">
                    {opt.key}
                  </span>
                  <input
                    value={opt.text}
                    onChange={event => setOptionText(index, event.target.value)}
                    className={controlClass}
                  />
                  <button
                    type="button"
                    onClick={() => removeOption(index)}
                    aria-label={t("Remove option")}
                    className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelClass}>{t("Correct answer")}</span>
            {questionType === "true_false" ? (
              <select
                value={correctAnswer.trim().toUpperCase() === "F" ? "F" : "T"}
                onChange={event => setCorrectAnswer(event.target.value)}
                className={controlClass}
              >
                <option value="T">T</option>
                <option value="F">F</option>
              </select>
            ) : (
              <input
                value={correctAnswer}
                onChange={event => setCorrectAnswer(event.target.value)}
                className={controlClass}
              />
            )}
          </label>
          <label className="block">
            <span className={labelClass}>{t("Your answer")}</span>
            <input
              value={userAnswer}
              onChange={event => setUserAnswer(event.target.value)}
              className={controlClass}
            />
          </label>
        </div>

        {showOptions && options.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {options
              .filter(opt => opt.text.trim())
              .map(opt => {
                const picked = answerKeys(correctAnswer).includes(opt.key);
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => pickAnswer(opt.key)}
                    aria-pressed={picked}
                    className={`rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                      picked
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    {opt.key}
                  </button>
                );
              })}
          </div>
        )}

        <label className="block">
          <span className={labelClass}>{t("Explanation")}</span>
          <textarea
            value={explanation}
            onChange={event => setExplanation(event.target.value)}
            rows={3}
            className={areaClass}
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelClass}>{t("Source")}</span>
            <input
              value={sourceTitle}
              onChange={event => setSourceTitle(event.target.value)}
              className={controlClass}
            />
          </label>
          {showOptions && (
            <label className="block">
              <span className={labelClass}>{t("Option layout")}</span>
              <select
                value={optionLayout}
                onChange={event => setOptionLayout(event.target.value as OptionLayout)}
                className={controlClass}
              >
                {OPTION_LAYOUTS.map(layout => (
                  <option key={layout} value={layout}>
                    {t(
                      layout === "1col"
                        ? "One per row"
                        : layout === "2col"
                          ? "Two per row"
                          : "Four per row",
                    )}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </div>
    </Dialog>
  );
}
