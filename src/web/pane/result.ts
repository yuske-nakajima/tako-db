import type { Cell, Rows, Source, View } from "../../messages.js";
import { cellText } from "../cell.js";
import { button, copyText, element } from "../dom.js";
import { Grid, type Position } from "../grid.js";
import { messages } from "../language.js";
import { isAbort, readRows, reasonOf, request } from "./request.js";
import { ValuePanel } from "./value.js";

const PAGE = 200;

export interface ResultSource {
  connection: string;
  source: Source;
  /** 行を 1 つに決める列。 */
  key: string[];
  record: boolean;
}

/** 表と、その読み込み、絞り込み、コピー、書き出し。 */
export class ResultPanel {
  readonly grid: Grid;
  readonly #status = element("span", { className: "hint status" });
  readonly #error = element("p", { className: "error", hidden: true });
  readonly #value = new ValuePanel(() => this.grid.element.focus());
  readonly #stop = button(messages.stop, () => this.stop());
  readonly #tools: HTMLElement;
  readonly element: HTMLElement;
  #source: ResultSource | null = null;
  #view: View = {};
  #more = false;
  #total: number | null = null;
  #running: AbortController | null = null;

  constructor(onSelect: () => void) {
    this.grid = new Grid({
      onSort: (sort) => {
        const { sort: _, ...rest } = this.#view;
        void this.#change(sort ? { ...rest, sort } : rest);
      },
      onFilter: (filters) => void this.#change({ ...this.#view, filters }),
      onMore: () => void this.#next(),
      onSelect: (position) => {
        this.#value.hide();
        if (position) onSelect();
      },
      onOpen: (position) => void this.#open(position),
      onCopy: (position) => void this.#copy(position),
    });
    this.#status.setAttribute("role", "status");
    this.#stop.hidden = true;
    this.#tools = element(
      "span",
      { className: "group", hidden: true },
      button(messages.filter, () => this.grid.toggleFilters(this.#view)),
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

  get selectedValue(): { row: number; column: string; cell: Cell } | null {
    const { selected, rows, columns } = this.grid;
    if (!selected) return null;
    return {
      row: selected.row + 1,
      column: columns[selected.column]?.name ?? "",
      cell: rows[selected.row]?.[selected.column] ?? null,
    };
  }

  clear(): void {
    this.stop();
    this.#source = null;
    this.element.hidden = true;
  }

  stop(): void {
    this.#running?.abort();
  }

  /** @returns 読めたら true */
  async show(source: ResultSource): Promise<boolean> {
    this.#source = source;
    this.#view = source.key.length > 0 ? { key: source.key } : {};
    this.#total = null;
    this.element.hidden = false;
    this.grid.setRows([]);
    this.grid.setColumns([], [], {});
    const isRead = await this.#load(0);
    if (isRead) void this.#count(source);
    return isRead;
  }

  async #count(wanted: ResultSource): Promise<void> {
    if (!("table" in wanted.source) || !this.#more) return;
    try {
      const { count } = await request<{ count: number }>("count", {
        connection: wanted.connection,
        ...wanted.source,
      });
      if (this.#source !== wanted) return;
      this.#total = count;
      this.#showStatus();
    } catch {
      // 数えきれないテーブルでは、件数を出さない
    }
  }

  async #change(view: View): Promise<void> {
    this.#view = view;
    await this.#load(0);
  }

  async #next(): Promise<void> {
    if (!this.#more || this.#running) return;
    await this.#load(this.grid.rows.length);
  }

  async #load(offset: number): Promise<boolean> {
    const wanted = this.#source;
    if (!wanted) return false;
    this.stop();
    const running = new AbortController();
    this.#running = running;
    this.#stop.hidden = false;
    this.#status.textContent = messages.loading;
    const { connection, source, record } = wanted;
    try {
      const page = await readRows(
        {
          connection,
          source,
          view: this.#view,
          offset,
          limit: PAGE,
          record: record && offset === 0 && !this.#view.sort,
        },
        running.signal,
      );
      if (this.#running !== running) return false;
      this.#show(page, offset);
      return true;
    } catch (error) {
      if (this.#running !== running) return false;
      // 続きを読めなかったときに、同じ失敗を繰り返さない
      this.#more = false;
      this.#error.hidden = false;
      this.#error.textContent = isAbort(error)
        ? (messages.errors.cancelled ?? "")
        : reasonOf(error);
      return false;
    } finally {
      if (this.#running === running) {
        this.#running = null;
        this.#stop.hidden = true;
        this.#showStatus();
        // 読んでいる間に、さらに下まで動かされている
        if (this.#more) this.grid.draw();
      }
    }
  }

  #show({ columns, rows, more }: Rows, offset: number): void {
    this.#error.hidden = true;
    this.#more = more;
    this.#tools.hidden = false;
    if (offset === 0) this.grid.setColumns(columns, rows, this.#view);
    this.grid.setRows(
      offset === 0 ? rows : [...this.grid.rows, ...rows],
      offset > 0,
    );
  }

  #showStatus(): void {
    const { length } = this.grid.rows;
    const isWhole = !this.#view.filters?.length;
    this.#status.textContent =
      length === 0
        ? messages.noRows
        : this.#more && this.#total !== null && isWhole
          ? messages.rowsOf(length, this.#total)
          : messages.rows(length, this.#more);
  }

  /** 一覧で切った値は、その行だけを読み直す。 */
  async #full({ row, column }: Position): Promise<Cell> {
    const cell = this.grid.rows[row]?.[column] ?? null;
    if (!this.#source || cell === null || typeof cell !== "object") return cell;
    const { connection, source } = this.#source;
    const { rows } = await readRows({
      connection,
      source,
      view: this.#view,
      offset: row,
      limit: 1,
      full: true,
    });
    return rows[0]?.[column] ?? null;
  }

  async #open(position: Position): Promise<void> {
    const name = this.grid.columns[position.column]?.name ?? "";
    try {
      this.#value.show(name, await this.#full(position));
    } catch (error) {
      this.#status.textContent = reasonOf(error);
    }
  }

  async #copy(position: Position): Promise<void> {
    try {
      const cell = await this.#full(position);
      const isCopied = await copyText(cell === null ? "" : cellText(cell));
      this.#status.textContent = isCopied
        ? messages.copied
        : messages.notCopied;
    } catch (error) {
      this.#status.textContent = reasonOf(error);
    }
  }

  /** tako の枠はダウンロードを許さないので、新しいタブで受け取る。 */
  async #export(): Promise<void> {
    if (!this.#source) return;
    const { connection, source } = this.#source;
    try {
      const { ticket } = await request<{ ticket: string }>("export", {
        connection,
        source,
        view: this.#view,
      });
      const link = element("a");
      link.href = `/export/${ticket}`;
      link.target = "_blank";
      link.rel = "noopener";
      link.click();
    } catch (error) {
      this.#status.textContent = reasonOf(error);
    }
  }
}
