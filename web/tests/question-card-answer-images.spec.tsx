import { render, screen } from "@testing-library/react";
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
    question: "Which ocean?",
    question_type: "single_choice",
    options: { A: "Pacific", B: "Atlantic" },
    correct_answer: "B",
    explanation: "",
    difficulty: "",
    user_answer: "A",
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

it("shows the images the learner attached to the answer", () => {
  renderCard({
    user_answer_images: [
      {
        id: "a1",
        url: "/files/attachments/owner/a1/answer.png",
        filename: "answer.png",
        mime_type: "image/png",
      },
    ],
  });
  const image = screen.getByAltText("answer.png") as HTMLImageElement;
  expect(image.getAttribute("src")).toContain("/files/attachments/owner/a1/answer.png");
});

it("names the paper an imported question came from", () => {
  renderCard({ source_title: "高一上期中" });
  expect(screen.getByText("高一上期中")).toBeInTheDocument();
});

it("shows no import provenance when the question has no source", () => {
  renderCard({ origin_ref: "practice-import" });
  expect(screen.queryByText("practice-import")).not.toBeInTheDocument();
});
