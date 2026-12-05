/**
 * The text of a selection in a rendered message, as the learner meant it.
 *
 * Rendered KaTeX reads back as Unicode glyphs that match nothing the model
 * wrote; these helpers put the original TeX back so a quoted passage carries
 * the same Markdown the message was written in. A table is read back the same
 * way: the words of its cells are not the table the learner saw, so it is
 * rebuilt as a Markdown table from the cells the selection covers.
 */

const MAX_SELECTED_TEXT_LENGTH = 12_000;

/** Collapse selection-only whitespace while preserving paragraph breaks. */
export function normalizeSelectedText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_SELECTED_TEXT_LENGTH);
}

/** Wrap KaTeX's raw TeX annotation in the Markdown math delimiters we store. */
export function wrapLatexSource(tex: string, display: boolean): string {
  const body = tex.trim();
  if (!body) return "";
  return display ? `$$${body}$$` : `$${body}$`;
}

/** Read the original TeX embedded by KaTeX's default htmlAndMathml output. */
export function extractTexAnnotation(root: ParentNode): string | null {
  const annotation = root.querySelector(
    'annotation[encoding="application/x-tex"]',
  );
  const text = annotation?.textContent?.trim() ?? "";
  return text || null;
}

/** Test helper for the annotation emitted by KaTeX renderToString. */
export function extractTexAnnotationFromHtml(html: string): string | null {
  const match = html.match(
    /<annotation\b[^>]*\bencoding\s*=\s*["']application\/x-tex["'][^>]*>([\s\S]*?)<\/annotation>/i,
  );
  if (!match) return null;
  return decodeXmlText(match[1]).trim() || null;
}

/** Prefer original LaTeX over rendered KaTeX glyphs in a DOM selection. */
export function textFromDomSelection(selection: Selection | null): string {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return "";
  }
  return normalizeSelectedText(
    rewriteRangePreferringKatexLatex(selection.getRangeAt(0)),
  );
}

function rewriteRangePreferringKatexLatex(range: Range): string {
  const roots = intersectingKatexRoots(range);

  if (roots.length === 1) {
    const root = roots[0];
    const start = nodeElement(range.startContainer);
    const end = nodeElement(range.endContainer);
    if (start && end && root.contains(start) && root.contains(end)) {
      const tex = extractTexAnnotation(root);
      if (tex) return wrapLatexSource(tex, isDisplayKatex(root));
    }
  }

  // A table cannot survive as plain text, so its cells are read back.
  const tables = intersectingTables(range);
  if (roots.length === 0 && tables.length === 0) return range.toString();

  const holder = document.createElement("div");
  holder.appendChild(range.cloneContents());
  replaceKatexWithSource(holder, roots);
  ensureTableWrappers(holder);
  replaceTablesWithMarkdown(holder);
  return holder.textContent ?? range.toString();
}

function replaceKatexWithSource(holder: HTMLElement, roots: Element[]): void {
  const cloned = Array.from(
    holder.querySelectorAll(".katex-display, .katex"),
  ).filter(
    (element) =>
      !(
        element.classList.contains("katex") && element.closest(".katex-display")
      ),
  );

  cloned.forEach((element, index) => {
    const live = roots[index] ?? null;
    const tex =
      (live ? extractTexAnnotation(live) : null) ||
      extractTexAnnotation(element);
    if (!tex) return;
    element.replaceWith(
      document.createTextNode(
        wrapLatexSource(tex, isDisplayKatex(live ?? element)),
      ),
    );
  });
}

/**
 * Put a table's rows back inside a table.
 *
 * `cloneContents` clones the children of the range's common ancestor, so a
 * table selected on its own arrives as its rows without the table around
 * them. Those rows are put back into a table of their own.
 */
function ensureTableWrappers(holder: HTMLElement): void {
  const children = Array.from(holder.children);
  const groups = children.filter(
    (child) =>
      child.tagName === "THEAD" ||
      child.tagName === "TBODY" ||
      child.tagName === "TFOOT",
  );
  const rows = children.filter((child) => child.tagName === "TR");
  const cells = children.filter(
    (child) => child.tagName === "TD" || child.tagName === "TH",
  );
  if (!groups.length && !rows.length && !cells.length) return;

  const table = document.createElement("table");
  holder.insertBefore(table, groups[0] ?? rows[0] ?? cells[0]);
  for (const group of groups) table.appendChild(group);

  const body = document.createElement("tbody");
  if (rows.length) {
    for (const row of rows) body.appendChild(row);
  } else if (cells.length) {
    const row = document.createElement("tr");
    body.appendChild(row);
    for (const cell of cells) row.appendChild(cell);
  }
  if (body.childNodes.length) table.appendChild(body);
}

/** Put every selected table back as a Markdown table. */
function replaceTablesWithMarkdown(holder: HTMLElement): void {
  const tables = Array.from(holder.querySelectorAll("table"));
  for (const table of tables) {
    // A table already carried away by an outer one, or a nested table that
    // rides along inside its parent cell.
    if (!table.parentNode) continue;
    if (table.parentElement?.closest("table")) continue;
    const markdown = tableToMarkdown(table);
    if (!markdown) continue;
    table.replaceWith(document.createTextNode(`\n\n${markdown}\n\n`));
  }
}

/** A Markdown table for the rows the selection covers. */
export function tableToMarkdown(table: Element): string {
  const matrix: string[][] = [];
  let hasHeader = false;
  for (const row of Array.from(table.querySelectorAll("tr"))) {
    const cells = Array.from(row.querySelectorAll("th, td"));
    if (!cells.length) continue;
    matrix.push(cells.map((cell) => cellMarkdown(cell)));
    if (cells.some((cell) => cell.tagName === "TH")) hasHeader = true;
  }
  if (!matrix.length) return "";

  const columns = Math.max(...matrix.map((row) => row.length));
  const padded = matrix.map((row) => {
    const cells = [...row];
    while (cells.length < columns) cells.push("");
    return cells;
  });
  const head = hasHeader ? padded[0] : Array.from({ length: columns }, () => "");
  const body = hasHeader ? padded.slice(1) : padded;
  return [
    `| ${head.join(" | ")} |`,
    `| ${Array.from({ length: columns }, () => "---").join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n");
}

/** One cell, as the text that goes between the pipes. */
function cellMarkdown(cell: Element): string {
  const text = inlineMarkdown(cell).replace(/\s*\n\s*/g, " ").trim();
  return text.replace(/\|/g, "\\|");
}

/** The inline Markdown of a cell's content. */
function inlineMarkdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? "";
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const element = node as Element;
  const inner = Array.from(element.childNodes).map(inlineMarkdown).join("");
  switch (element.tagName) {
    case "STRONG":
    case "B":
      return inner.trim() ? `**${inner.trim()}**` : inner;
    case "EM":
    case "I":
      return inner.trim() ? `*${inner.trim()}*` : inner;
    case "CODE":
      return inner.trim() ? `\`${inner.trim()}\`` : inner;
    case "A": {
      const href = element.getAttribute("href");
      return href ? `[${inner.trim()}](${href})` : inner;
    }
    case "BR":
      return " ";
    case "IMG": {
      const alt = element.getAttribute("alt") ?? "";
      return alt ? `![${alt}]()` : "";
    }
    case "TABLE":
      return tableToMarkdown(element);
    default:
      return inner;
  }
}

function intersectingTables(range: Range): Element[] {
  const scope = nodeElement(range.commonAncestorContainer);
  if (!scope) return [];
  const searchRoot =
    scope.closest("[data-chat-message-id], .md-renderer, .prose") ?? scope;
  return Array.from(searchRoot.querySelectorAll("table")).filter((table) => {
    try {
      return range.intersectsNode(table);
    } catch {
      return false;
    }
  });
}

function intersectingKatexRoots(range: Range): Element[] {
  const scope = nodeElement(range.commonAncestorContainer);
  if (!scope) return [];
  const searchRoot =
    scope.closest("[data-chat-message-id], .md-renderer, .prose") ?? scope;
  return Array.from(
    searchRoot.querySelectorAll(".katex-display, .katex"),
  ).filter((element) => {
    if (
      element.classList.contains("katex") &&
      element.closest(".katex-display")
    ) {
      return false;
    }
    try {
      return range.intersectsNode(element);
    } catch {
      return false;
    }
  });
}

function isDisplayKatex(root: Element): boolean {
  return (
    root.classList.contains("katex-display") ||
    Boolean(root.closest(".katex-display"))
  );
}

function nodeElement(node: Node): Element | null {
  return node.nodeType === Node.ELEMENT_NODE
    ? (node as Element)
    : node.parentElement;
}

function decodeXmlText(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
