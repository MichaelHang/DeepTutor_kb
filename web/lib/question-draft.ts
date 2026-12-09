import {
  type NotebookEntry,
  type NotebookEntryUpdate,
  type OptionLayout,
} from "@/lib/notebook-api";
import { optionLayoutOf } from "@/lib/practice-content";
import type { PreviewQuestion } from "@/lib/practice-api";

/**
 * The editable face of one question.
 *
 * The import preview and the question bank correct the same thing, so they
 * share one shape: the fields a learner may fix, plus the identity the import
 * gave the question — an edited question stays the same question, it does not
 * become a second one.
 */
export interface QuestionDraft {
  /** The identity the import gave this question. */
  question_id?: string;
  question: string;
  question_type: string;
  options: Record<string, string>;
  correct_answer: string;
  explanation: string;
  difficulty: string;
  /** Where the question came from — a paper, a workbook. */
  source_title: string;
  option_layout: OptionLayout;
  user_answer: string;
  tags?: string[];
}

/** A question as the import endpoint hands it over. */
export function draftFromPreview(question: PreviewQuestion): QuestionDraft {
  return {
    question_id: question.question_id,
    question: question.question ?? "",
    question_type: question.question_type || "short_answer",
    options: { ...(question.options || {}) },
    correct_answer: question.correct_answer ?? "",
    explanation: question.explanation ?? "",
    difficulty: question.difficulty ?? "",
    source_title: question.source_title ?? "",
    option_layout: optionLayoutOf(question.option_layout),
    user_answer: question.user_answer ?? "",
    tags: [...(question.tags || [])],
  };
}

/** A question as the question bank holds it. */
export function draftFromEntry(entry: NotebookEntry): QuestionDraft {
  return {
    question: entry.question ?? "",
    question_type: entry.question_type || "short_answer",
    options: { ...(entry.options || {}) },
    correct_answer: entry.correct_answer ?? "",
    explanation: entry.explanation ?? "",
    difficulty: entry.difficulty ?? "",
    source_title: entry.source_title ?? "",
    option_layout: optionLayoutOf(entry.option_layout),
    user_answer: entry.user_answer ?? "",
  };
}

/**
 * The row the import endpoint takes back.
 *
 * Every field the preview produced is sent, not just the edited ones: the
 * endpoint re-reads the row the way it read the file, and keeps the identity
 * the preview gave it.
 */
export function draftToRow(draft: QuestionDraft): Record<string, unknown> {
  return {
    question_id: draft.question_id,
    question: draft.question,
    question_type: draft.question_type,
    options: draft.options,
    correct_answer: draft.correct_answer,
    explanation: draft.explanation,
    difficulty: draft.difficulty,
    user_answer: draft.user_answer,
    source_title: draft.source_title,
    option_layout: draft.option_layout,
    tags: draft.tags ?? [],
  };
}

function sameOptions(
  left: Record<string, string>,
  right: Record<string, string>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every(
    key => rightKeys.includes(key) && left[key] === right[key],
  );
}

/**
 * Only the fields the learner actually changed.
 *
 * The server treats a changed stem, option list or answer key as a new
 * question and releases the grade that belonged to the old one. Sending a
 * field nobody touched would throw that grade away for nothing.
 */
export function changedFields(
  entry: NotebookEntry,
  draft: QuestionDraft,
): NotebookEntryUpdate {
  const original = draftFromEntry(entry);
  const updates: NotebookEntryUpdate = {};
  if (draft.question !== original.question) updates.question = draft.question;
  if (draft.question_type !== original.question_type)
    updates.question_type = draft.question_type;
  if (!sameOptions(draft.options, original.options))
    updates.options = draft.options;
  if (draft.correct_answer !== original.correct_answer)
    updates.correct_answer = draft.correct_answer;
  if (draft.explanation !== original.explanation)
    updates.explanation = draft.explanation;
  if (draft.difficulty !== original.difficulty)
    updates.difficulty = draft.difficulty;
  if (draft.source_title !== original.source_title)
    updates.source_title = draft.source_title;
  if (draft.option_layout !== original.option_layout)
    updates.option_layout = draft.option_layout;
  if (draft.user_answer !== original.user_answer)
    updates.user_answer = draft.user_answer;
  return updates;
}
