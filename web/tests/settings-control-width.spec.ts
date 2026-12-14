import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(path.join(process.cwd(), file), "utf8");

/**
 * These are layout rules that jsdom cannot measure — it has no cascade and no
 * box model — so they are checked where the mistake actually lives: in the
 * class list and in the stylesheet that decides which one wins.
 */
it("lets a width utility override the fill of a settings control", () => {
  const shared = read("components/settings/shared.tsx");
  const base = shared.match(/export const fieldControlClass =\s*"([^"]+)"/)?.[1] ?? "";
  // A `w-full` utility is emitted after every other width, so it silently beat
  // the `w-28` / `w-[320px]` written after it: the control kept the full width
  // of its cell and squeezed whatever sat beside it. The fill belongs to a
  // components-layer class, which any width utility outranks.
  expect(base).toContain("dt-field-width");
  expect(base).not.toMatch(/\bw-full\b/);

  const css = read("app/globals.css");
  const components = css.slice(
    css.indexOf("@layer components"),
    css.indexOf("@layer utilities"),
  );
  expect(components).toMatch(/\.dt-field-width\s*\{[^}]*width:\s*100%/);
});

it("keeps the model download button on one line", () => {
  const source = read("components/settings/MinerUEngineSettings.tsx");
  const row = source.slice(source.indexOf('title={t("Download models")}'));
  const buttons = row.slice(0, row.indexOf("</SettingRow>"));
  // Beside a select, a shrinking button took one character per line.
  expect(buttons).toMatch(/shrink-0/);
  expect(buttons).toMatch(/whitespace-nowrap/);
});

it("gives a workspace name a floor of its own", () => {
  const source = read("features/settings/sections/WorkspaceSettingsSection.tsx");
  const heading = source.match(/<h3 className="([^"]+)">\{label\}<\/h3>/)?.[1] ?? "";
  // The row of actions beside it is wide and sits on the row even while it is
  // invisible, so the name needs a minimum width or it collapses to one
  // character per line.
  expect(heading).toMatch(/min-w-/);
});
