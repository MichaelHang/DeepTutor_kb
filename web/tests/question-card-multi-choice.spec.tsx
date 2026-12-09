import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import QuestionCard from "@/components/space/question-bank/QuestionCard";
import type { NotebookEntry } from "@/lib/notebook-api";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (value: string) => value }),
}));
vi.mock("@/components/common/MarkdownRenderer", () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("@/components/space/question-bank/CategoryMenu", () => ({
  default: () => null,
}));
vi.mock("@/shared/ui/Tooltip", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

function entry(overrides: Partial<NotebookEntry> = {}): NotebookEntry {
  return {
    id: 1,
    session_id: "",
    session_title: "",
    turn_id: "",
    question_id: "q1",
    question: "Pick every prime",
    question_type: "multi_choice",
    options: { A: "2", B: "4", C: "5", D: "9" },
    // A multiple-choice answer names several options.
    correct_answer: "A,C",
    explanation: "",
    difficulty: "",
    user_answer: "A,B",
    user_answer_images: [],
    source: "import",
    material_id: "",
    material_title: "",
    section_id: "",
    section_title: "",
    source_title: "",
    score_trend: "new",
    assessment_type: "",
    result: "incorrect",
    is_correct: false,
    resolved: false,
    bookmarked: false,
    followup_session_id: "",
    created_at: 1,
    updated_at: 1,
    ...overrides,
  } as NotebookEntry;
}

function renderCard(overrides: Partial<NotebookEntry> = {}) {
  return render(
    <QuestionCard
      entry={entry(overrides)}
      categories={[]}
      selected={false}
      disabled={false}
      onToggleSelected={vi.fn()}
      onToggleBookmark={vi.fn()}
      onToggleResolved={vi.fn()}
      onDelete={vi.fn()}
      onFile={vi.fn(async () => true)}
      onUnfile={vi.fn(async () => true)}
      onCreateAndFile={vi.fn(async () => true)}
    />,
  );
}

it("marks every option a multiple-choice answer names", () => {
  renderCard();
  // The reference answer names A and C; both must show as correct.
  expect(screen.getAllByText("✓ Correct")).toHaveLength(2);
  // The learner's wrong pick is marked too.
  expect(screen.getByText("✗ Your pick")).toBeInTheDocument();
});

it("keeps the single-choice answer marking unchanged", () => {
  renderCard({
    question_type: "single_choice",
    correct_answer: "B",
    user_answer: "A",
  });
  expect(screen.getAllByText("✓ Correct")).toHaveLength(1);
  expect(screen.getByText("✗ Your pick")).toBeInTheDocument();
});
