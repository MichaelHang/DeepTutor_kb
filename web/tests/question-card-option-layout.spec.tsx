import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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

function renderCard(
  overrides: Partial<NotebookEntry> = {},
  onSetOptionLayout?: (layout: "1col" | "2col" | "4col") => Promise<boolean>,
) {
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
      onSetOptionLayout={onSetOptionLayout}
    />,
  );
}

function optionGrid() {
  const grid = screen.getByText("Pacific").closest("div.grid");
  expect(grid).not.toBeNull();
  return grid as HTMLElement;
}

it("puts one option per row by default", () => {
  renderCard();
  expect(optionGrid().className).toContain("grid-cols-1");
});

it("packs the options into a row when the question asks for it", () => {
  renderCard({ option_layout: "4col" });
  expect(optionGrid().className).toContain("grid-cols-4");
});

it("offers the three layouts on the question itself", async () => {
  const onSetOptionLayout = vi.fn(async () => true);
  renderCard({ option_layout: "2col" }, onSetOptionLayout);
  fireEvent.click(screen.getByLabelText("Option layout"));
  fireEvent.click(screen.getByText("Four per row"));
  await waitFor(() => expect(onSetOptionLayout).toHaveBeenCalledWith("4col"));
});

it("hides the layout control on a question without options", () => {
  renderCard({ options: {} }, vi.fn(async () => true));
  expect(screen.queryByLabelText("Option layout")).not.toBeInTheDocument();
});
