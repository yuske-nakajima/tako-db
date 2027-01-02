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
  #hasValue = false;
  /** 利用者が選ぶか、選ぶのをやめるたびに増やす。 */
  #turn = 0;
  /** 添える内容を選んだときに開いていたテーブル。 */
  #opened = "";

  readonly handlers = {
    onChoose: (place: Place, selection: Selection) =>
      this.#attach(place, selection, this.#location),
    onArrange: (place: Place) => this.#arrange(place),
  };

  constructor(private readonly app: App) {}

  get #location(): string {
    const { connection, schema, table } = this.app.location;
    return JSON.stringify([connection, schema, table]);
  }

  /** 開いているテーブルが、前に選んだときと替わっていれば添える。見せ方を替えただけなら、選んだ値を保つ。 */
  follow(): void {
    const place = this.#place;
    const { connection } = this.app.location;
    // 読み直した構造から、添えたテーブルがなくなっている
    if (place?.connection === connection && !this.app.has(place)) this.clear();
    if (this.app.location.pointed || this.#location === this.#opened) return;
    this.chooseTable();
  }

  /** 利用者が読み直して並びが外れたら、添えた並びも外す。選んだ値は保つ。 */
  rearrange(): void {
    const place = this.#place;
    if (place && "table" in place && !this.#hasValue)
      this.#report(selectionOf(place, this.app.data.arrangementOf(place)));
  }

  /** 利用者が、テーブルを選んだ。 */
  chooseTable(): void {
    const { data, location } = this.app;
    const place = tablePlace(this.app);
    if (place) this.#attach(place, data.arrangementOf(place), this.#location);
    else {
      this.clear();
      // ないテーブルを開いているなら、できたあとの follow で添える
      if (location.table === null) this.#opened = this.#location;
    }
  }

  /**
   * 利用者が、並びを変え始めた。
   * @returns 読み終えたら呼ぶ。待つ間に利用者が別の場所を選んでいれば、何もしない
   */
  #arrange(place: Place): (selection: Selection) => void {
    const turn = this.#turn;
    const location = this.#location;
    return (selection) => {
      if (this.#turn === turn) this.#attach(place, selection, location);
      else if (isSamePlace(this.#place, place))
        this.#attach(place, selection, this.#opened);
    };
  }

  /** 接続か、その中身が替わった。開いているテーブルがあれば、次の follow で添え直す。 */
  clear(): void {
    this.#turn += 1;
    this.#place = null;
    this.#opened = "";
    this.#report(null);
  }

  /** @param location 選んだときに開いていた場所 */
  #attach(place: Place, selection: Selection, location: string): void {
    this.#turn += 1;
    this.#place = place;
    this.#hasValue = selection.value !== null;
    this.#opened =
      "table" in place
        ? JSON.stringify([place.connection, place.schema, place.table])
        : location;
    this.app.adopt(place);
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

function tablePlace({ location, table }: App): Place | null {
  const { connection } = location;
  return connection && table
    ? { connection, schema: table.schema, table: table.name }
    : null;
}
