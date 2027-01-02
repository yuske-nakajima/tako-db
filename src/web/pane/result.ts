import type { Cell, Rows } from "../../messages.js";
import { copyCell } from "../cell.js";
import { button, element } from "../dom.js";
import { Grid, type Position } from "../grid.js";
import { messages } from "../language.js";
import { countText } from "./count-text.js";
import { RowLoader } from "./loader.js";
import { reasonOf, request } from "./request.js";
import { readSelection, type Selection } from "./selection.js";
import { exportCsv, type ResultSource, readFull } from "./source.js";
import { ValuePanel } from "./value.js";

/** 指し示しで、読んだ行をそのまま使う時間。 */
const FRESH_MS = 60_000;

/** 表と、その読み込み、絞り込み、コピー、書き出し。 */
export class ResultPanel {
  readonly grid: Grid;
  readonly #status = element("span", { className: "hint status" });
  readonly #error = element("p", { className: "error", hidden: true });
  readonly #value = new ValuePanel(() => this.grid.element.focus());
  readonly #stop = button(messages.stop, () => this.stop());
  readonly #filter = button(messages.filter, () =>
    this.grid.toggleFilters(this.#loader.view),
  );
  readonly #tools: HTMLElement;
  readonly element: HTMLElement;
  #total: number | null = null;
  #counting = new AbortController();
  readonly #loader = new RowLoader({
    onStart: () => {
      this.#stop.hidden = false;
      this.#status.textContent = messages.loading;
    },
    onPage: (page, offset) => this.#show(page, offset),
    onFail: (error) => {
      this.#error.hidden = false;
      this.#error.textContent = reasonOf(error);
    },
    onEnd: () => {
      this.#stop.hidden = true;
      this.#showStatus();
      // 読んでいる間に、さらに下まで動かされている
      if (this.#loader.more) this.grid.draw();
    },
  });

  constructor(onSelect: () => void) {
    this.grid = new Grid({
      onSort: (sort) => this.#loader.sort(sort),
      onFilter: (filters) => this.#loader.filter(filters),
      onMore: () => this.#loader.next(this.grid.rows.length),
      onSelect: () => {
        this.#value.hide();
        onSelect();
      },
      onOpen: (position) =>
        void this.#value
          .open(this.grid.columns[position.column]?.name ?? "", () =>
            this.#full(position),
          )
          .catch((error) => {
            this.#status.textContent = reasonOf(error);
          }),
      onCopy: (position) => void this.#copy(position),
    });
    this.#status.setAttribute("role", "status");
    this.#stop.hidden = true;
    this.#tools = element(
      "span",
      { className: "group", hidden: true },
      this.#filter,
      button(messages.copy, () => {
        if (this.grid.selected) void this.#copy(this.grid.selected);
      }),
      button(messages.saveCsv, () => void this.#export()),
    );
    this.element = element(
      "div",
      { className: "result", hidden: true },
      element(
        "div",
        { className: "bar" },
        this.#status,
        this.#stop,
        this.#tools,
      ),
      this.#error,
      this.grid.element,
      this.#value.element,
    );
  }

  /** 聞くときに添える、選んだ値と並び。 */
  get selection(): Selection {
    return readSelection(
      this.grid,
      this.#loader.source?.key ?? [],
      this.#loader.view,
    );
  }

  clear(): void {
    this.#counting.abort();
    this.#loader.clear();
    this.#empty();
    this.element.hidden = true;
  }

  #empty(): void {
    this.grid.setRows([]);
    this.grid.setColumns([], [], {});
  }

  /** 並べ替えも絞り込みもなく、lastAt よりあとに読み始めた行か。 */
  isFresh(lastAt: number): boolean {
    return this.#loader.plainAt > Math.max(lastAt, Date.now() - FRESH_MS);
  }

  stop(): void {
    this.#loader.stop();
  }

  /** @returns 読めたら true */
  async show(source: ResultSource): Promise<boolean> {
    this.#counting.abort();
    this.#total = null;
    this.element.hidden = false;
    // 前の表が残っていると、行を空にしたときに続きを読み始める
    this.#loader.clear();
    this.#empty();
    const isRead = await this.#loader.start(source);
    if (isRead) void this.#count(source);
    return isRead;
  }

  async #count(wanted: ResultSource): Promise<void> {
    if (!("table" in wanted.source) || !this.#loader.more) return;
    this.#counting = new AbortController();
    try {
      const { count } = await request<{ count: number }>(
        "count",
        { connection: wanted.connection, ...wanted.source },
        this.#counting.signal,
      );
      if (this.#loader.source !== wanted) return;
      this.#total = count;
      this.#showStatus();
    } catch {
      // 数えきれないテーブルでは、件数を出さない
    }
  }

  #show({ columns, rows, isFixed = false }: Rows, offset: number): void {
    this.grid.isFixed = this.#filter.hidden = isFixed;
    this.#error.hidden = true;
    this.#tools.hidden = false;
    if (offset === 0) this.grid.setColumns(columns, rows, this.#loader.view);
    this.grid.setRows(
      offset === 0 ? rows : [...this.grid.rows, ...rows],
      offset > 0,
    );
  }

  #showStatus(): void {
    const { more, view } = this.#loader;
    const { length } = this.grid.rows;
    const hasFailed = length === 0 && !this.#error.hidden;
    const isFiltered = Boolean(view.filters?.length);
    this.#filter.setAttribute("aria-pressed", String(isFiltered));
    this.#status.textContent = hasFailed
      ? ""
      : countText(length, more, isFiltered ? null : this.#total);
  }

  async #full({ row, column }: Position): Promise<Cell> {
    const shown = this.grid.rows[row] ?? [];
    return this.#loader.source
      ? readFull(this.#loader.source, this.#loader.view, { row, column }, shown)
      : (shown[column] ?? null);
  }

  async #copy(position: Position): Promise<void> {
    try {
      this.#status.textContent = await copyCell(await this.#full(position));
    } catch (error) {
      this.#status.textContent = reasonOf(error);
    }
  }

  async #export(): Promise<void> {
    if (!this.#loader.source) return;
    try {
      await exportCsv(this.#loader.source, this.#loader.view);
    } catch (error) {
      this.#status.textContent = reasonOf(error);
    }
  }
}
