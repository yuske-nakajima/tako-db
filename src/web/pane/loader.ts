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
  /** 読んでいる途中の、並べ替えと絞り込み。 */
  #wanted: View = {};
  #failedAt = 0;
  #running: AbortController | null = null;

  constructor(private readonly events: LoaderEvents) {}

  /** @returns 読めたら true */
  start(source: ResultSource): Promise<boolean> {
    this.source = source;
    this.view = source.key.length > 0 ? { key: source.key } : {};
    this.more = false;
    return this.#load(0, this.view);
  }

  clear(): void {
    this.stop();
    this.source = null;
  }

  stop(): void {
    this.#running?.abort();
  }

  sort(sort: View["sort"]): void {
    const { sort: _, ...rest } = this.#wanted;
    void this.#load(0, sort ? { ...rest, sort } : rest);
  }

  filter(filters: NonNullable<View["filters"]>): void {
    void this.#load(0, { ...this.#wanted, filters });
  }

  /** @param offset 読み終えた行の数 */
  next(offset: number): void {
    if (!this.more || this.#running) return;
    // 失敗の知らせを出すと表の高さが変わり、すぐにまた呼ばれる
    if (Date.now() - this.#failedAt < RETRY_MS) return;
    void this.#load(offset, this.view);
  }

  async #load(offset: number, view: View): Promise<boolean> {
    if (!this.source) return false;
    const { connection, source, record } = this.source;
    this.stop();
    const running = new AbortController();
    this.#running = running;
    this.#wanted = view;
    this.events.onStart();
    try {
      const page = await readRows(
        {
          connection,
          source,
          view,
          offset,
          limit: PAGE,
          record: record && offset === 0 && !view.sort,
        },
        running.signal,
      );
      if (this.#running !== running) return false;
      this.view = view;
      this.more = page.more;
      this.events.onPage(page, offset);
      return true;
    } catch (error) {
      if (this.#running !== running) return false;
      this.#wanted = this.view;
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
