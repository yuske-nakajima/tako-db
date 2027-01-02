import type { Cell, ResultColumn, View } from "../messages.js";
import { element } from "./dom.js";
import { GridBody, type Position, ROW_HEIGHT } from "./grid-body.js";
import { createHead } from "./grid-head.js";
import { movePosition } from "./grid-keys.js";
import { applyWidths, MIN_WIDTH, measureColumns } from "./grid-width.js";
import { messages } from "./language.js";

/** 見えている範囲の外に、余分に置く行の数。 */
const MARGIN = 10;

export type { Position };

export interface GridEvents {
  onSort: (sort: View["sort"]) => void;
  onFilter?: (filters: NonNullable<View["filters"]>) => void;
  /** 絞り込みの欄に打った。onFilter は、打ち終わるのを待ってから呼ぶ。 */
  onTyping?: () => void;
  /** 下の端に近づいた。 */
  onMore: () => void;
  onSelect: (position: Position | null) => void;
  /** 利用者が、値を選んだ。 */
  onChoose?: () => void;
  /** Enter かダブルクリックで、値を開く。 */
  onOpen: (position: Position) => void;
  onCopy: (position: Position) => void;
}

/** 結果の表。見えている行だけを置くので、行が多くても重くならない。 */
export class Grid {
  readonly element = element("div", { className: "grid" });
  readonly #body = new GridBody();
  #head = element("div");
  columns: ResultColumn[] = [];
  rows: Cell[][] = [];
  selected: Position | null = null;
  /** 並べ替えと絞り込みをさせない。setColumns の前に決める。 */
  isFixed = false;
  #widths: number[] = [];
  #isFiltering = false;
  #frame = 0;

  constructor(private readonly events: GridEvents) {
    this.element.tabIndex = 0;
    this.element.setAttribute("role", "grid");
    this.element.setAttribute("aria-label", messages.result);
    this.element.append(this.#head, this.#body.element);
    this.element.addEventListener("scroll", () => this.#request());
    this.element.addEventListener("keydown", (event) => this.#key(event));
    this.#body.element.addEventListener("click", ({ target }) => {
      const position = this.#body.locate(target);
      if (position) this.#choose(position);
    });
    this.#body.element.addEventListener("dblclick", ({ target }) => {
      const position = this.#body.locate(target);
      if (position) events.onOpen(position);
    });
    new ResizeObserver(() => this.#request()).observe(this.element);
  }

  /** 列が替わったときに、表を作り直す。同じ列なら幅を保ち、打っている間は絞り込みの欄を作り直さない。 */
  setColumns(columns: ResultColumn[], sample: Cell[][], view: View): void {
    const isSame =
      columns.length === this.columns.length &&
      columns.every(({ name }, index) => name === this.columns[index]?.name);
    this.columns = columns;
    if (!isSame) this.#widths = measureColumns(columns, sample);
    const { activeElement } = document;
    const isInHead = this.#head.contains(activeElement);
    if (isSame && isInHead && activeElement instanceof HTMLInputElement) {
      this.#measure();
      return;
    }
    const buttons = [...this.#head.querySelectorAll<Element>("button")];
    const focused = activeElement ? buttons.indexOf(activeElement) : -1;
    this.#drawHead(view);
    this.#head.querySelectorAll("button")[focused]?.focus();
  }

  #drawHead(view: View): void {
    const head = createHead(this.columns, view, this.#isFiltering, {
      ...(this.isFixed ? {} : this.events),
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
    // 欄がないと、絞り込んでいることに気づけない
    else this.events.onFilter?.([]);
  }

  #measure(): void {
    applyWidths(this.element, this.rows.length, this.#widths);
  }

  /** 行を入れ替える。keep なら、見ている位置と選んだ値を保つ。 */
  setRows(rows: Cell[][], keep = false): void {
    this.rows = rows;
    this.element.setAttribute("aria-rowcount", String(rows.length));
    this.#measure();
    if (!keep) {
      this.#body.clear();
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
    this.#body.draw(first, last, this.rows, this.columns);
    this.#body.mark(this.selected);
    if (last > this.rows.length - MARGIN * 2) this.events.onMore();
  }

  #choose(position: Position): void {
    this.select(position);
    this.events.onChoose?.();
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
    this.#body.point(row);
    this.draw();
    return this.#body.find(row, column);
  }

  #key(event: KeyboardEvent): void {
    if (event.target !== this.element || this.rows.length === 0) return;
    const page = Math.floor(this.element.clientHeight / ROW_HEIGHT) - 2;
    const moved = movePosition(event, this.selected, page, {
      row: this.rows.length,
      column: this.columns.length,
    });
    if (moved) this.#choose(moved);
    else if (event.key === "Enter" && this.selected)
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
