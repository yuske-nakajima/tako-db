import type { Rows, View } from "../../messages.js";
import { readRows } from "./request.js";
import type { ResultSource } from "./source.js";

const PAGE = 200;
/** 続きを読めなかったあと、次に試すまでの時間。 */
const RETRY_MS = 1000;

export interface LoaderEvents {
  onStart: () => void;
  onPage: (page: Rows, offset: number) => void;
  onFail: (error: unknown) => void;
  onEnd: () => void;
}

/** 行を分けて読む。新しい依頼を始めたら、前の依頼を止める。 */
export class RowLoader {
  source: ResultSource | null = null;
  /** 示している行の、並べ替えと絞り込み。 */
  view: View = {};
  more = false;
  /** 並べ替えも絞り込みもない行を、読み始めた時刻。ほかの行を示していれば 0。 */
  plainAt = 0;
  /** 読んでいる途中の、並べ替えと絞り込み。 */
  #wanted: View = {};
  #columns: string[] = [];
  #failedAt = 0;
  #running: AbortController | null = null;

  constructor(private readonly events: LoaderEvents) {}

  /** @returns 読めたら true */
  start(source: ResultSource): Promise<boolean> {
    this.source = source;
    this.plainAt = 0;
    this.view = source.key.length > 0 ? { key: source.key } : {};
    this.more = false;
    return this.#load(0, this.view, source.record);
  }

  clear(): void {
    this.stop();
    this.source = null;
    this.view = {};
    this.more = false;
    this.plainAt = 0;
  }

  stop(): void {
    this.#running?.abort();
  }

  /** @returns 並べ替えて、読めたら true */
  sort(sort: View["sort"]): Promise<boolean> {
    const { sort: _, ...rest } = this.#wanted;
    return this.#arrange(sort ? { ...rest, sort } : rest);
  }

  /** @returns 絞り込みを変えて、読めたら true */
  async filter(filters: NonNullable<View["filters"]>): Promise<boolean> {
    const { filters: old = [], ...rest } = this.#wanted;
    if (old.length === 0 && filters.length === 0) return false;
    return this.#arrange(filters.length > 0 ? { ...rest, filters } : rest);
  }

  #arrange({ columns: _, ...view }: View): Promise<boolean> {
    const isArranged = view.sort || view.filters;
    return this.#load(
      0,
      isArranged ? { ...view, columns: this.#columns } : view,
    );
  }

  /** @param offset 読み終えた行の数 */
  next(offset: number): void {
    if (!this.more || this.#running) return;
    // 失敗の知らせを出すと表の高さが変わり、すぐにまた呼ばれる
    if (Date.now() - this.#failedAt < RETRY_MS) return;
    void this.#load(offset, this.view);
  }

  /** @param record 利用者が実行したクエリとして、履歴に残すか */
  async #load(offset: number, view: View, record = false): Promise<boolean> {
    if (!this.source) return false;
    const { connection, source } = this.source;
    this.stop();
    const running = new AbortController();
    this.#running = running;
    this.#wanted = view;
    const startedAt = Date.now();
    const { plainAt } = this;
    // 読み終えると行が入れ替わるので、今の行を指し示しに使わせない
    if (offset === 0) this.plainAt = 0;
    this.events.onStart();
    try {
      const page = await readRows(
        {
          connection,
          source,
          view,
          offset,
          limit: PAGE,
          record,
        },
        running.signal,
      );
      if (this.#running !== running) return false;
      this.view = view;
      if (offset === 0) {
        this.plainAt = view.sort || view.filters ? 0 : startedAt;
        this.#columns = page.columns.map(({ name }) => name);
      }
      this.more = page.more;
      this.events.onPage(page, offset);
      return true;
    } catch (error) {
      if (this.#running !== running) return false;
      this.#wanted = this.view;
      this.plainAt = plainAt;
      this.#failedAt = Date.now();
      this.events.onFail(error);
      return false;
    } finally {
      if (this.#running === running) {
        this.#running = null;
        this.events.onEnd();
      }
    }
  }
}
