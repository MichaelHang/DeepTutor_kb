import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import QuestionCard from "@/components/space/question-bank/QuestionCard";
import { PracticeImport } from "@/components/learning/practice/PracticeImport";
import type { NotebookEntry } from "@/lib/notebook-api";
import type { QuestionDraft } from "@/lib/question-draft";
import * as api from "@/lib/practice-api";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (value: string) => value }),
}));
vi.mock("@/components/common/MarkdownRenderer", () => ({
  default: ({ content }: { content: string }) => (
    <div data-testid="markdown">{content}</div>
  ),
}));
vi.mock("@/components/space/question-bank/CategoryMenu", () => ({
  default: () => null,
}));
vi.mock("@/shared/ui/Tooltip", async importOriginal => ({
  ...(await importOriginal<typeof import("@/shared/ui/Tooltip")>()),
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/practice-api", async importOriginal => ({
  ...(await importOriginal<typeof api>()),
  previewPracticeImport: vi.fn(),
  commitPracticeImport: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(api.commitPracticeImport).mockResolvedValue({ created: 1, duplicates: 0 });
});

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

type EditHandler = (draft: QuestionDraft) => Promise<boolean | void> | boolean | void;

function renderCard(onEdit: EditHandler) {
  return render(
    <QuestionCard
      entry={entry()}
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
      onEdit={onEdit}
    />,
  );
}

it("corrects a question from the bank card", async () => {
  const onEdit = vi.fn(async (_draft: QuestionDraft) => true);
  renderCard(onEdit);
  fireEvent.click(screen.getByLabelText("Edit question"));
  const stem = await screen.findByDisplayValue("Which ocean?");
  fireEvent.change(stem, { target: { value: "Which sea?" } });
  fireEvent.change(screen.getByDisplayValue("B"), { target: { value: "A" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onEdit).toHaveBeenCalledOnce());
  const draft = onEdit.mock.calls[0][0];
  expect(draft.question).toBe("Which sea?");
  expect(draft.correct_answer).toBe("A");
  // Untouched fields keep their value.
  expect(draft.option_layout).toBe("1col");
});

it("refuses an answer that names no option", async () => {
  const onEdit = vi.fn(async (_draft: QuestionDraft) => true);
  renderCard(onEdit);
  fireEvent.click(screen.getByLabelText("Edit question"));
  fireEvent.change(await screen.findByDisplayValue("B"), { target: { value: "Z" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(
    await screen.findByText(
      "The answer must name existing option keys (multi-choice: A,C)",
    ),
  ).toBeInTheDocument();
  expect(onEdit).not.toHaveBeenCalled();
});

it("adds an option and lets the learner pick the answer", async () => {
  const onEdit = vi.fn(async (_draft: QuestionDraft) => true);
  renderCard(onEdit);
  fireEvent.click(screen.getByLabelText("Edit question"));
  fireEvent.click(await screen.findByRole("button", { name: "Add option" }));
  const blank = screen
    .getAllByRole("textbox")
    .find(input => (input as HTMLInputElement).value === "");
  fireEvent.change(blank!, { target: { value: "Arctic" } });
  fireEvent.click(screen.getByRole("button", { name: "C" }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onEdit).toHaveBeenCalledOnce());
  const draft = onEdit.mock.calls[0][0];
  expect(draft.options.C).toBe("Arctic");
  expect(draft.correct_answer).toBe("C");
});

it("shows the question typeset in the preview, not the raw source", async () => {
  vi.mocked(api.previewPracticeImport).mockResolvedValue({
    token: "e".repeat(32),
    total: 1,
    valid: 1,
    errors: [],
    samples: [],
    questions: [
      {
        question_id: "import:math",
        question: "求 $f(x)=x^2-4x+3$ 的最小值",
        question_type: "single_choice",
        options: { A: "$-1$", B: "$0$" },
        correct_answer: "A",
        explanation: "",
        difficulty: "",
        user_answer: "",
        source_title: "2024 Paper",
        option_layout: "2col",
        tags: [],
      },
    ],
  });
  render(<PracticeImport onClose={vi.fn()} onImported={vi.fn()} initialTarget="bank" />);
  fireEvent.change(screen.getByLabelText(/Choose a question file/), {
    target: { files: [new File(["q,a"], "questions.csv")] },
  });
  // The preview hands the question to the renderer instead of printing the
  // source: what the learner reads is what the bank will show.
  await waitFor(() =>
    expect(screen.getAllByTestId("markdown").map(node => node.textContent)).toContain(
      "求 $f(x)=x^2-4x+3$ 的最小值",
    ),
  );
  expect(screen.getAllByTestId("markdown").map(node => node.textContent)).toContain("$-1$");
  // The editor still holds the raw characters.
  fireEvent.click(screen.getByLabelText("Edit question"));
  expect(await screen.findByDisplayValue("求 $f(x)=x^2-4x+3$ 的最小值")).toBeInTheDocument();
});

it("lists every question in the import preview and sends the correction", async () => {
  vi.mocked(api.previewPracticeImport).mockResolvedValue({
    token: "d".repeat(32),
    total: 2,
    valid: 2,
    errors: [],
    samples: [],
    questions: [
      {
        question_id: "import:one",
        question: "Which ocean?",
        question_type: "single_choice",
        options: { A: "Pacific", B: "Atlantic" },
        correct_answer: "B",
        explanation: "",
        difficulty: "",
        user_answer: "",
        source_title: "2024 Paper",
        option_layout: "1col",
        tags: ["geo"],
      },
      {
        question_id: "import:two",
        question: "How many sides?",
        question_type: "short_answer",
        options: {},
        correct_answer: "4",
        explanation: "",
        difficulty: "",
        user_answer: "",
        source_title: "2024 Paper",
        option_layout: "1col",
        tags: [],
      },
    ],
  });
  render(<PracticeImport onClose={vi.fn()} onImported={vi.fn()} initialTarget="bank" />);
  fireEvent.change(screen.getByLabelText(/Choose a question file/), {
    target: { files: [new File(["q,a"], "questions.csv")] },
  });
  expect(await screen.findByText("How many sides?")).toBeInTheDocument();
  fireEvent.click(screen.getAllByLabelText("Edit question")[0]);
  fireEvent.change(await screen.findByDisplayValue("Which ocean?"), {
    target: { value: "Which sea?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Which sea?")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Confirm import" }));
  await waitFor(() => expect(api.commitPracticeImport).toHaveBeenCalledOnce());
  const [token, rows] = vi.mocked(api.commitPracticeImport).mock.calls[0];
  expect(token).toBe("d".repeat(32));
  const sent = rows as { question: string; question_id: string; source_title: string }[];
  expect(sent[0].question).toBe("Which sea?");
  // The identity the preview gave the question survives the edit.
  expect(sent[0].question_id).toBe("import:one");
  expect(sent[0].source_title).toBe("2024 Paper");
  expect(sent).toHaveLength(2);
});
