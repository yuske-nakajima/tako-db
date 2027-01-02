import {
  reportTakoViewing,
  type TakoSelection,
} from "@yuske-nakajima/tako-plugin-kit";
import type { App } from "./app.js";
import { type Place, selectionOf } from "./reference.js";
import { NO_SELECTION, type Selection } from "./selection.js";

/**
 * 利用者が選んだ場所を、tako のチャットに知らせる。Claude が指した場所は、選んだことにしない。
 * tako は、送るか外した内容と違うものが届くと札を出す。そのため、添える内容は、利用者が選んだときにだけ変える。
 */
export class Viewing {
  #reported = "null";
  /** 添える内容を選んだときに開いていたテーブル。 */
  #opened = "";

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
    const place = tablePlace(this.app);
    this.#attach(place && selectionOf(place, NO_SELECTION));
  }

  /** 利用者が、値を選ぶか、並びを変えるか、クエリを実行した。 */
  chooseRows(place: Place | null, selection: Selection): void {
    if (place) this.#attach(selectionOf(place, selection));
  }

  /** 接続か、その中身が替わった。開いているテーブルがあれば、次の follow で添え直す。 */
  clear(): void {
    this.#attach(null);
    this.#opened = "";
  }

  #attach(selection: TakoSelection | null): void {
    this.#opened = this.#location;
    const reported = JSON.stringify(selection);
    if (reported === this.#reported) return;
    this.#reported = reported;
    reportTakoViewing({ cwd: null, selection });
  }
}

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
