import { render, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import MarkdownRenderer from "@/components/common/MarkdownRenderer";
import { initI18n } from "@/i18n/init";
import { practiceMarkdown } from "@/lib/practice-content";

initI18n("en");

/**
 * A paper writes its stem over several lines, and Markdown drops a single
 * newline inside a paragraph — so the stem used to arrive as one run-on
 * line. These two cover both renderers: the plain one and the maths one.
 */
it("breaks a stem into the lines it was written with", async () => {
  const { container } = render(
    <MarkdownRenderer content={practiceMarkdown("第一行\n第二行\n第三行")} variant="prose" />,
  );
  await waitFor(() => expect(container.querySelectorAll("br")).toHaveLength(2));
});

it("breaks a stem that carries maths too", async () => {
  const { container } = render(
    <MarkdownRenderer
      content={practiceMarkdown("已知 $x=1$\n求 $y=2$\n则（　）")}
      variant="prose"
      enableMath
    />,
  );
  await waitFor(() => expect(container.querySelectorAll("br")).toHaveLength(2));
});
