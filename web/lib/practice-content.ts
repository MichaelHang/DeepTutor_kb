import {
  DEFAULT_OPTION_LAYOUT,
  type OptionLayout,
} from "@/lib/notebook-api";

/**
 * A line that starts a block of its own.
 *
 * Markdown breaks the paragraph there on its own, so such a line never needs
 * a hard break of its own.
 */
const BLOCK_START =
  /^(?:#{1,6}(\s|$)|>\s?|[-*+]\s|\d+[.)]\s|\||(?:-{3,}|\*{3,}|_{3,})\s*$)/;

/** What a line is, for the sake of the breaks between lines. */
type LineKind = "blank" | "block" | "text" | "fenced";

/**
 * Classify every line of a document.
 *
 * A fenced code block and a display-math block keep their own lines: a hard
 * break inside them would change what they mean.
 */
function classifyLines(lines: string[]): LineKind[] {
  const kinds: LineKind[] = [];
  let inFence = false;
  let inMath = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      kinds.push("fenced");
      continue;
    }
    if (inFence) {
      kinds.push("fenced");
      continue;
    }
    const mathFences = (trimmed.match(/\$\$/g) ?? []).length;
    if (mathFences === 1) inMath = !inMath;
    if (inMath || mathFences > 0) {
      kinds.push("block");
      continue;
    }
    kinds.push(!trimmed ? "blank" : BLOCK_START.test(trimmed) ? "block" : "text");
  }
  return kinds;
}

/**
 * Keep the line breaks the paper had.
 *
 * A Markdown file wraps its lines where the author wrote them, and Markdown
 * drops a single newline inside a paragraph — so a stem written over three
 * lines arrives as one run-on line. Two trailing spaces turn each break into
 * a hard one.
 */
function keepLineBreaks(content: string): string {
  const lines = content.split("\n").map(line => line.replace(/\r$/, ""));
  const kinds = classifyLines(lines);
  const out = lines.slice();
  for (let i = 1; i < lines.length; i++) {
    if (kinds[i] !== "text" || kinds[i - 1] !== "text") continue;
    out[i - 1] = `${out[i - 1].replace(/[ \t]+$/, "")}  `;
  }
  return out.join("\n");
}

/** Older generated stems sometimes put a fenced block directly after prose. */
export function practiceMarkdown(content: string): string {
  const separated = content.replace(/([^\n])(```[\w+-]*[ \t]*\r?\n)/g, "$1\n\n$2");
  return keepLineBreaks(separated);
}

/**
 * The column class a choice question's options sit in.
 *
 * The column names are written out on purpose: a class name built at
 * runtime never reaches Tailwind's scanner, and the grid would fall back
 * to a single column.
 */
const OPTION_LAYOUT_COLUMNS: Record<OptionLayout, string> = {
  "1col": "grid-cols-1",
  "2col": "grid-cols-2",
  "4col": "grid-cols-4",
};

export function optionLayoutOf(layout: string | undefined | null): OptionLayout {
  return layout && layout in OPTION_LAYOUT_COLUMNS
    ? (layout as OptionLayout)
    : DEFAULT_OPTION_LAYOUT;
}

/**
 * One per row is the default: a long option reads better on its own line,
 * and a learner can always pack the short ones in.
 */
export function optionLayoutGrid(layout: string | undefined | null): string {
  return OPTION_LAYOUT_COLUMNS[optionLayoutOf(layout)];
}
