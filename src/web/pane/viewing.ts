import {
  reportTakoViewing,
  type TakoSelection,
} from "@yuske-nakajima/tako-plugin-kit";
import type { App } from "./app.js";
import { type Place, selectionOf } from "./reference.js";
import type { Selection } from "./selection.js";

/**
 * 利用者が選んだ場所を、tako のチャットに知らせる。Claude が指した場所は、選んだことにしない。
 * tako は、送るか外した内容と違うものが届くと札を出す。そのため、添える内容は、利用者が選んだときにだけ変える。
 */
export class Viewing {
  #reported = "null";
  #place: Place | null = null;
  /** 添える内容を選んだときに開いていたテーブル。 */
  #opened = "";

  readonly handlers = {
    onChoose: (place: Place | null, selection: Selection) =>
      this.chooseRows(place, selection),
    onArrange: (place: Place | null) => this.arrange(place),
  };

  constructor(private readonly app: App) {}

  get #location(): string {
    const { connection, schema, table } = this.app.location;
    return JSON.stringify([connection, schema, table]);
  }

  /** 開いているテーブルが、前に選んだときと替わっていれば添える。見せ方を替えただけなら、選んだ値を保つ。 */
  follow(): void {
    if (this.app.location.pointed || this.#location === this.#opened) return;
    this.chooseTable();
  }

  /** 利用者が、テーブルを選んだ。 */
  chooseTable(): void {
    const { data, location, table } = this.app;
    const place = tablePlace(this.app);
    if (place && location.connection && table)
      this.#attach(place, data.arrangementOf(location.connection, table));
    else {
      this.clear();
      // ないテーブルを開いているなら、できたあとの follow で添える
      if (location.table === null) this.#opened = this.#location;
    }
  }

  /** 利用者が、値を選ぶか、クエリを実行した。 */
  chooseRows(place: Place | null, selection: Selection): void {
    if (place) this.#attach(place, selection);
  }

  /**
   * 利用者が、並びを変え始めた。
   * @returns 読み終えたら呼ぶ。待つ間に利用者が別の場所を選んでいれば、何もしない
   */
  arrange(place: Place | null): (selection: Selection) => void {
    const before = this.#place;
    return (selection) => {
      if (this.#place === before || isSamePlace(this.#place, place))
        this.chooseRows(place, selection);
    };
  }

  /** 接続か、その中身が替わった。開いているテーブルがあれば、次の follow で添え直す。 */
  clear(): void {
    this.#place = null;
    this.#opened = "";
    this.#report(null);
  }

  #attach(place: Place, selection: Selection): void {
    this.#place = place;
    this.#opened = this.#location;
    this.#report(selectionOf(place, selection));
  }

  #report(selection: TakoSelection | null): void {
    const reported = JSON.stringify(selection);
    if (reported === this.#reported) return;
    this.#reported = reported;
    reportTakoViewing({ cwd: null, selection });
  }
}

const isSamePlace = (one: Place | null, other: Place | null) =>
  JSON.stringify(one) === JSON.stringify(other);

export function tablePlace({ location, table }: App): Place | null {
  const { connection } = location;
  return connection && table
    ? { connection, schema: table.schema, table: table.name }
    : null;
}

export function queryPlace({ location, query }: App): Place | null {
  const { connection } = location;
  return connection && query.sql !== null
    ? { connection, sql: query.sql }
    : null;
}
