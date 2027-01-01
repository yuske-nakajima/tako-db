import type { Cell, ResultColumn } from "../messages.js";
import { isNumber, showCell } from "./cell.js";
import { element } from "./dom.js";

export const ROW_HEIGHT = 28;

export interface Position {
  row: number;
  column: number;
}

const cellId = ({ row, column }: Position) => `cell-${row}-${column}`;

function createLine(
  row: number,
  cells: Cell[],
  columns: ResultColumn[],
): HTMLElement {
  const line = element("div", { className: "grid-row" });
  line.setAttribute("role", "row");
  line.setAttribute("aria-rowindex", String(row + 1));
  line.style.top = `${row * ROW_HEIGHT}px`;
  const number = element(
    "div",
    { className: "grid-number" },
    (row + 1).toLocaleString(),
  );
  number.setAttribute("role", "rowheader");
  line.append(number);
  cells.forEach((cell, column) => {
    const box = element("div", { className: "grid-cell" }, showCell(cell));
    box.setAttribute("role", "gridcell");
    box.setAttribute("aria-selected", "false");
    box.id = cellId({ row, column });
    if (isNumber(cell, columns[column]?.type ?? ""))
      box.classList.add("number");
    line.append(box);
  });
  return line;
}

/** 見えている行だけを置く欄。 */
export class GridBody {
  readonly element = element("div", { className: "grid-body" });
  /** 置いた行。要素を使い回し、光らせている要素や押している途中の要素を消さない。 */
  #lines = new Map<number, HTMLElement>();
  /** 指し示された行。見えている範囲の外でも残す。 */
  #pointed: number | null = null;

  clear(): void {
    for (const line of this.#lines.values()) line.remove();
    this.#lines.clear();
    this.#pointed = null;
  }

  /** first から last の手前までの行を置く。 */
  draw(
    first: number,
    last: number,
    rows: Cell[][],
    columns: ResultColumn[],
  ): void {
    this.element.style.height = `${rows.length * ROW_HEIGHT}px`;
    const lines = new Map<number, HTMLElement>();
    const place = (row: number) =>
      lines.set(
        row,
        this.#lines.get(row) ?? createLine(row, rows[row] ?? [], columns),
      );
    for (let row = first; row < last; row += 1) place(row);
    if (this.#pointed !== null && !lines.has(this.#pointed))
      place(this.#pointed);
    for (const [row, line] of this.#lines) if (!lines.has(row)) line.remove();
    for (const line of lines.values())
      if (!line.isConnected) this.element.append(line);
    this.#lines = lines;
  }

  /** 選んだ値に印を付ける。 */
  mark(selected: Position | null): void {
    const cell = selected && this.#cell(selected);
    for (const old of this.element.querySelectorAll('[aria-selected="true"]'))
      if (old !== cell) old.setAttribute("aria-selected", "false");
    cell?.setAttribute("aria-selected", "true");
  }

  /** 置いたままにする行を決める。 */
  point(row: number): void {
    this.#pointed = row;
  }

  find(row: number, column: number | null): HTMLElement | null {
    if (column === null) return this.#lines.get(row) ?? null;
    return this.#cell({ row, column });
  }

  #cell(position: Position): HTMLElement | null {
    return (
      this.#lines
        .get(position.row)
        ?.querySelector<HTMLElement>(`#${cellId(position)}`) ?? null
    );
  }

  /** 押された要素のある場所。 */
  locate(target: EventTarget | null): Position | null {
    const id = (target as Element | null)?.closest?.(".grid-cell")?.id;
    const [, row, column] = id?.split("-").map(Number) ?? [];
    return row === undefined || column === undefined ? null : { row, column };
  }
}
