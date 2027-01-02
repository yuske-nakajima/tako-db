import type { Cell, ResultColumn } from "../messages.js";
import { showCell } from "./cell.js";

export const MIN_WIDTH = 48;
const MAX_WIDTH = 320;

/** 見出しと始めの行の長さから、列の幅を決める。 */
export const measureColumns = (
  columns: ResultColumn[],
  sample: Cell[][],
): number[] =>
  columns.map(({ name }, index) => {
    const lengths = sample
      .slice(0, 50)
      .map((row) => showCell(row[index] ?? null).textContent?.length ?? 0);
    const longest = Math.max(name.length + 3, ...lengths);
    return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * 8 + 20));
  });

/** 行の番号の列を足して、CSS に幅を渡す。 */
export function applyWidths(
  grid: HTMLElement,
  rowCount: number,
  columns: number[],
): void {
  const widths = [Math.max(40, String(rowCount).length * 9 + 16), ...columns];
  grid.style.setProperty(
    "--columns",
    widths.map((width) => `${width}px`).join(" "),
  );
  grid.style.setProperty(
    "--width",
    `${widths.reduce((sum, width) => sum + width, 0)}px`,
  );
}
