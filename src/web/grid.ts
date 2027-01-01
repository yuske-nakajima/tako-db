import type { Cell, ResultColumn, View } from "../messages.js";
import { isNumber, showCell } from "./cell.js";
import { element } from "./dom.js";
import { createHead } from "./grid-head.js";
import { messages } from "./language.js";

export const ROW_HEIGHT = 28;
/** 見えている範囲の外に、余分に置く行の数。 */
const MARGIN = 10;
const MIN_WIDTH = 48;
const MAX_WIDTH = 320;

export interface Position {
  row: number;
  column: number;
}

export interface GridEvents {
  onSort: (sort: View["sort"]) => void;
  onFilter?: (filters: NonNullable<View["filters"]>) => void;
  /** 下の端に近づいた。 */
  onMore: () => void;
  onSelect: (position: Position | null) => void;
  /** Enter かダブルクリックで、値を開く。 */
  onOpen: (position: Position) => void;
  onCopy: (position: Position) => void;
}

/** 結果の表。見えている行だけを置くので、行が多くても重くならない。 */
export class Grid {
  readonly element = element("div", { className: "grid" });
  readonly #body = element("div", { className: "grid-body" });
  #head = element("div");
  columns: ResultColumn[] = [];
  rows: Cell[][] = [];
  selected: Position | null = null;
  #widths: number[] = [];
  #isFiltering = false;
  #frame = 0;

  constructor(private readonly events: GridEvents) {
    this.element.tabIndex = 0;
    this.element.setAttribute("role", "grid");
    this.element.setAttribute("aria-label", messages.result);
    this.element.append(this.#head, this.#body);
    this.element.addEventListener("scroll", () => this.#request());
    this.element.addEventListener("keydown", (event) => this.#key(event));
    this.#body.addEventListener("click", ({ target }) => {
      const position = this.#find(target);
      if (position) this.select(position);
    });
    this.#body.addEventListener("dblclick", ({ target }) => {
      const position = this.#find(target);
      if (position) events.onOpen(position);
    });
    new ResizeObserver(() => this.#request()).observe(this.element);
  }

  /** 列が替わったときに、表を作り直す。同じ列なら、幅と絞り込みの欄を保つ。 */
  setColumns(columns: ResultColumn[], sample: Cell[][], view: View): void {
    const isSame =
      columns.length === this.columns.length &&
      columns.every(({ name }, index) => name === this.columns[index]?.name);
    this.columns = columns;
    if (!isSame)
      this.#widths = columns.map(({ name }, index) => {
        const lengths = sample
          .slice(0, 50)
          .map((row) => showCell(row[index] ?? null).textContent?.length ?? 0);
        const longest = Math.max(name.length + 3, ...lengths);
        return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest * 8 + 20));
      });
    if (isSame && this.#head.contains(document.activeElement)) {
      // 絞り込みの欄に打っている間は、欄を作り直さない
      this.#measure();
      return;
    }
    this.#drawHead(view);
  }

  #drawHead(view: View): void {
    const head = createHead(this.columns, view, this.#isFiltering, {
      onSort: this.events.onSort,
      onFilter: this.events.onFilter,
      onResize: (index, change) => {
        this.#widths[index] = Math.max(
          MIN_WIDTH,
          (this.#widths[index] ?? MIN_WIDTH) + change,
        );
        this.#measure();
      },
    });
    this.#head.replaceWith(head);
    this.#head = head;
    this.#measure();
  }

  toggleFilters(view: View): void {
    this.#isFiltering = !this.#isFiltering;
    this.#drawHead(view);
    if (this.#isFiltering) this.#head.querySelector("input")?.focus();
  }

  #measure(): void {
    const digits = String(this.rows.length).length;
    const widths = [Math.max(40, digits * 9 + 16), ...this.#widths];
    this.element.style.setProperty(
      "--columns",
      widths.map((width) => `${width}px`).join(" "),
    );
    this.element.style.setProperty(
      "--width",
      `${widths.reduce((sum, width) => sum + width, 0)}px`,
    );
  }

  /** 行を入れ替える。keep なら、見ている位置と選んだ値を保つ。 */
  setRows(rows: Cell[][], keep = false): void {
    this.rows = rows;
    this.#body.style.height = `${rows.length * ROW_HEIGHT}px`;
    this.element.setAttribute("aria-rowcount", String(rows.length));
    this.#measure();
    if (!keep) {
      this.element.scrollTop = 0;
      this.select(null);
    }
    this.draw();
  }

  #request(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => this.draw());
  }

  draw(): void {
    const { scrollTop, clientHeight } = this.element;
    const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - MARGIN);
    const last = Math.min(
      this.rows.length,
      Math.ceil((scrollTop + clientHeight) / ROW_HEIGHT) + MARGIN,
    );
    const shown: HTMLElement[] = [];
    for (let row = first; row < last; row += 1) shown.push(this.#row(row));
    this.#body.replaceChildren(...shown);
    if (last > this.rows.length - MARGIN * 2) this.events.onMore();
  }

  #row(row: number): HTMLElement {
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
    (this.rows[row] ?? []).forEach((cell, column) => {
      const box = element("div", { className: "grid-cell" }, showCell(cell));
      box.setAttribute("role", "gridcell");
      box.id = `cell-${row}-${column}`;
      if (isNumber(cell, this.columns[column]?.type ?? ""))
        box.classList.add("number");
      const isSelected =
        this.selected?.row === row && this.selected.column === column;
      box.setAttribute("aria-selected", String(isSelected));
      line.append(box);
    });
    return line;
  }

  #find(target: EventTarget | null): Position | null {
    const id = (target as Element | null)?.closest?.(".grid-cell")?.id;
    const [, row, column] = id?.split("-").map(Number) ?? [];
    return row === undefined || column === undefined ? null : { row, column };
  }

  select(position: Position | null): void {
    this.selected = position;
    if (position) {
      this.reveal(position);
      this.element.setAttribute(
        "aria-activedescendant",
        `cell-${position.row}-${position.column}`,
      );
    } else this.element.removeAttribute("aria-activedescendant");
    this.draw();
    this.events.onSelect(position);
  }

  /** 値が見えるところまで動かす。 */
  reveal({ row, column }: Position): void {
    const head = this.#head.offsetHeight;
    const box = this.element;
    const top = row * ROW_HEIGHT;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + ROW_HEIGHT + head > box.scrollTop + box.clientHeight)
      box.scrollTop = top + ROW_HEIGHT + head - box.clientHeight;
    const cell = this.#head.children[column + 1] as HTMLElement | undefined;
    if (!cell) return;
    const number = (this.#head.children[0] as HTMLElement).offsetWidth;
    if (cell.offsetLeft - number < box.scrollLeft)
      box.scrollLeft = cell.offsetLeft - number;
    else if (
      cell.offsetLeft + cell.offsetWidth >
      box.scrollLeft + box.clientWidth
    )
      box.scrollLeft = cell.offsetLeft + cell.offsetWidth - box.clientWidth;
  }

  /** 光らせる要素。値、列の見出し、行の番号のどれか。 */
  find(row: number | null, column: number | null): HTMLElement | null {
    if (row === null)
      return column === null
        ? this.element
        : ((this.#head.children[column + 1] as HTMLElement) ?? null);
    this.reveal({ row, column: column ?? 0 });
    this.draw();
    const cell = document.getElementById(`cell-${row}-${column ?? 0}`);
    return column === null ? (cell?.parentElement ?? null) : cell;
  }

  #key(event: KeyboardEvent): void {
    if (event.target !== this.element || this.rows.length === 0) return;
    const at = this.selected ?? { row: -1, column: 0 };
    const page = Math.floor(this.element.clientHeight / ROW_HEIGHT) - 2;
    const moves: Record<string, [number, number]> = {
      ArrowDown: [1, 0],
      ArrowUp: [-1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
      PageDown: [page, 0],
      PageUp: [-page, 0],
    };
    const move = moves[event.key];
    if (move && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const clamp = (value: number, count: number) =>
        Math.max(0, Math.min(count - 1, value));
      this.select({
        row: clamp(at.row + move[0], this.rows.length),
        column: clamp(at.column + move[1], this.columns.length),
      });
    } else if (event.key === "Enter" && this.selected)
      this.events.onOpen(this.selected);
    else if (
      event.key === "c" &&
      (event.metaKey || event.ctrlKey) &&
      this.selected &&
      document.getSelection()?.isCollapsed !== false
    )
      this.events.onCopy(this.selected);
    else return;
    event.preventDefault();
  }
}
