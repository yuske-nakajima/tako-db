import { setTakoLocation } from "@yuske-nakajima/tako-plugin-kit";
import type { Schema, Table } from "../../messages.js";
import { element, need } from "../dom.js";
import { messages } from "../language.js";
import { DataPanel } from "./data.js";
import { Diagram } from "./diagram.js";
import { editConnection } from "./form.js";
import { isSameDatabase, KnownConnections } from "./known.js";
import {
  type Location,
  moveLocation,
  NOWHERE,
  type Tab,
  writeLocation,
} from "./location.js";
import { QueryPanel } from "./query.js";
import type { Place } from "./reference.js";
import { readSchema, reasonOf } from "./request.js";
import { createStructure, findTable } from "./structure.js";
import { TableList } from "./tables.js";
import { Toolbar } from "./toolbar.js";
import { Viewing } from "./viewing.js";

/** 接続、テーブル、見せ方を選び、それぞれの部品をつなぐ。 */
export class App {
  readonly #notice = need("notice");
  readonly #content = need("content");
  readonly #viewing = new Viewing(this);
  readonly #list = new TableList((table) => void this.pick(table));
  readonly data: DataPanel = new DataPanel(this.#viewing.handlers);
  readonly query: QueryPanel = new QueryPanel(this.#viewing.handlers);
  readonly #diagram = new Diagram({
    onPick: (table) => void this.pick(table),
    onAll: () => {
      void this.open({ table: null, pointed: false });
      this.#viewing.chooseTable();
    },
  });
  readonly #toolbar = new Toolbar({
    onConnect: (name) =>
      void this.open({
        connection: name,
        schema: null,
        table: null,
        pointed: false,
      }),
    onTab: (tab) => void this.open({ tab }),
    onRefresh: () => void this.refresh().then(() => this.#viewing.rearrange()),
    onEdit: (isNew) => void this.#edit(isNew),
  });
  readonly known = new KnownConnections();
  #schema: Schema | null = null;
  /** 構造を読んだ接続。接続がなければ null、読み直すなら undefined。 */
  #loaded: string | null | undefined;
  #schemaAt = 0;
  #turn = 0;
  #reading = new AbortController();
  location = NOWHERE;

  get table(): Table | null {
    const { schema, table } = this.location;
    return table === null ? null : findTable(this.#schema, { schema, table });
  }

  fail(error: unknown): void {
    this.#notice.textContent = reasonOf(error);
    this.#notice.hidden = false;
  }

  async start(location: Location): Promise<void> {
    await this.known.read();
    await this.open(location, true);
  }

  /** 今の接続の構造を読めているか。 */
  get isLoaded(): boolean {
    return this.#loaded !== undefined;
  }

  /** 構造と行の読み込みを止める。 */
  stop(): void {
    this.#reading.abort();
    this.data.stop();
    this.query.result.stop();
  }

  pick(table: Table): Promise<boolean> {
    const { tab } = this.location;
    const opened = this.open({
      schema: table.schema,
      table: table.name,
      tab: tab === "query" ? "data" : tab,
      pointed: false,
    });
    this.#viewing.chooseTable();
    return opened;
  }

  /**
   * 指定した場所を開く。省いた項目は、今のまま。
   * @returns 開けたら true。待つ間に別の場所を開いたら false
   */
  async open(change: Partial<Location>, replace = false): Promise<boolean> {
    const turn = ++this.#turn;
    this.#reading.abort();
    this.#reading = new AbortController();
    const { signal } = this.#reading;
    const wanted = moveLocation(this.location, change, this.known.names);
    const isSame = wanted.connection === this.location.connection;
    this.location = wanted;
    // 構造を読む間に、前の接続の場所を送らせない
    if (!isSame && !wanted.pointed) this.#viewing.clear();
    this.#notice.hidden = true;
    this.#toolbar.show(this.known.items, wanted.connection, wanted.tab);
    this.query.reset(wanted.connection);
    try {
      if (this.#loaded !== wanted.connection) {
        this.#schema = null;
        this.#loaded = undefined;
        this.data.clear();
        this.#list.show(null);
        this.#hint(messages.loading);
        const startedAt = Date.now();
        const schema = wanted.connection
          ? await readSchema(wanted.connection, signal)
          : null;
        if (turn !== this.#turn) return false;
        this.#schema = schema;
        this.#schemaAt = startedAt;
        this.#loaded = wanted.connection;
        this.#list.show(schema);
      }
      this.#list.select(this.table);
      this.#viewing.follow();
      if (!replace || change.connection !== undefined)
        setTakoLocation(writeLocation(this.location), { replace });
      return await this.#show(wanted.tab, turn);
    } catch (error) {
      if (turn !== this.#turn) return false;
      this.#content.replaceChildren();
      this.fail(error);
      return false;
    }
  }

  #hint(text: string): false {
    this.#content.replaceChildren(
      element("p", { className: "hint empty" }, text),
    );
    return false;
  }

  async #show(tab: Tab, turn: number): Promise<boolean> {
    const { table } = this;
    const schema = this.#schema;
    if (!schema) return this.#hint(messages.noConnections);
    if (tab === "query") {
      this.#content.replaceChildren(this.query.element);
      return true;
    }
    if (tab === "diagram") {
      this.#content.replaceChildren(this.#diagram.element);
      await this.#diagram.show(schema, table);
      return turn === this.#turn;
    }
    if (!table) return this.#hint(messages.pickTable);
    if (tab === "structure") {
      this.#content.replaceChildren(
        createStructure(table, schema, (picked) => void this.pick(picked)),
      );
      return true;
    }
    this.#content.replaceChildren(this.data.element);
    const { connection } = this.location;
    const isRead =
      connection !== null && (await this.data.open(connection, table));
    return isRead && turn === this.#turn;
  }

  /** 添えた場所が、読んだ構造にあるか。 */
  has(place: Place): boolean {
    return (
      !("table" in place) ||
      findTable(this.#schema, { schema: place.schema, table: place.table }) !==
        null
    );
  }

  /** Claude が開いたテーブルでも、利用者が中を選んだら、利用者が開いた場所にする。 */
  adopt(place: Place): void {
    const { connection, schema, table, pointed } = this.location;
    if (!pointed || !("table" in place)) return;
    if (
      place.connection !== connection ||
      place.schema !== schema ||
      place.table !== table
    )
      return;
    this.location = { ...this.location, pointed: false };
    setTakoLocation(writeLocation(this.location), { replace: true });
  }

  /** lastAt より前に読んだ構造と行を、次に開くときに読み直す。 */
  forget(lastAt: number): void {
    if (this.#schemaAt <= lastAt) this.#loaded = undefined;
    this.data.forget(lastAt);
  }

  /** 構造と行を読み直す。 */
  async refresh(): Promise<void> {
    const { connection } = this.location;
    const current = this.known.find(connection);
    try {
      await this.known.read();
    } catch (error) {
      this.fail(error);
      return;
    }
    if (!isSameDatabase(current, this.known.find(connection)))
      this.#forgetAll();
    this.#loaded = undefined;
    await this.open({}, true);
  }

  /** 同じ名前のまま別のデータベースに変わったので、前の結果と、添えたものを残さない。 */
  #forgetAll(): void {
    this.query.reset(null);
    this.#viewing.clear();
  }

  async #edit(isNew: boolean): Promise<void> {
    const current = isNew ? null : this.known.find(this.location.connection);
    const name = await editConnection(current);
    if (name === undefined) return;
    const isRead = await this.known.read().then(
      () => true,
      (error) => {
        this.fail(error);
        return false;
      },
    );
    const isSame = isSameDatabase(current, this.known.find(name));
    if (!isRead || !isSame) this.#forgetAll();
    this.#loaded = undefined;
    await this.open(
      current && name === current.name
        ? { connection: name }
        : { connection: name, schema: null, table: null, pointed: false },
    );
    this.#viewing.rearrange();
  }
}
