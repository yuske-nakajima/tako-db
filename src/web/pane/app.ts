import { setTakoLocation } from "@yuske-nakajima/tako-plugin-kit";
import type { ConnectionInfo, Schema, Table } from "../../messages.js";
import { element, need } from "../dom.js";
import { messages } from "../language.js";
import { Ask } from "./ask.js";
import { Diagram } from "./diagram.js";
import { editConnection } from "./form.js";
import {
  type Location,
  moveLocation,
  type Tab,
  writeLocation,
} from "./location.js";
import { placeOf } from "./place.js";
import { QueryPanel } from "./query.js";
import { readSchema, reasonOf, request } from "./request.js";
import { ResultPanel } from "./result.js";
import { tableSource } from "./source.js";
import { createStructure, findTable } from "./structure.js";
import { TableList } from "./tables.js";
import { Toolbar } from "./toolbar.js";

/** 接続、テーブル、見せ方を選び、それぞれの部品をつなぐ。 */
export class App {
  readonly #notice = need("notice");
  readonly #content = need("content");
  readonly #ask = new Ask(() => placeOf(this));
  readonly #list = new TableList((table) => void this.pick(table));
  readonly data = new ResultPanel(() => this.#ask.update());
  readonly query = new QueryPanel(() => this.#ask.update());
  readonly #diagram = new Diagram({
    onPick: (table) => void this.pick(table),
    onAll: () => void this.open({ table: null }),
  });
  readonly #toolbar = new Toolbar({
    onConnect: (name) =>
      void this.open({ connection: name, schema: null, table: null }),
    onTab: (tab) => void this.open({ tab }),
    onRefresh: () => void this.refresh(),
    onEdit: (isNew) => void this.#edit(isNew),
  });
  #connections: ConnectionInfo[] = [];
  #schema: Schema | null = null;
  /** 構造を読んだ接続。 */
  #loaded: string | null = null;
  #schemaAt = 0;
  #shownData: string | null = null;
  #turn = 0;
  location: Location = {
    connection: null,
    tab: "data",
    schema: null,
    table: null,
  };

  get table(): Table | null {
    const { schema, table } = this.location;
    return table === null ? null : findTable(this.#schema, { schema, table });
  }

  fail(error: unknown): void {
    this.#notice.textContent = reasonOf(error);
    this.#notice.hidden = false;
  }

  async start(location: Location): Promise<void> {
    await this.#readConnections();
    await this.open(location, true);
  }

  async #readConnections(): Promise<void> {
    this.#connections = await request<ConnectionInfo[]>("connections");
  }

  pick(table: Table): Promise<boolean> {
    const { tab } = this.location;
    return this.open({
      schema: table.schema,
      table: table.name,
      tab: tab === "query" ? "data" : tab,
    });
  }

  /**
   * 指定した場所を開く。省いた項目は、今のまま。
   * @returns 開けたら true。待つ間に別の場所を開いたら false
   */
  async open(change: Partial<Location>, replace = false): Promise<boolean> {
    const turn = ++this.#turn;
    const wanted = moveLocation(
      this.location,
      change,
      this.#connections.map(({ name }) => name),
    );
    this.location = wanted;
    this.#notice.hidden = true;
    this.#toolbar.show(this.#connections, wanted.connection, wanted.tab);
    this.query.reset(wanted.connection);
    try {
      if (this.#loaded !== wanted.connection) {
        this.#schema = null;
        this.#loaded = null;
        this.#shownData = null;
        this.data.clear();
        this.#list.show(null);
        this.#hint(messages.loading);
        const startedAt = Date.now();
        const schema = wanted.connection
          ? await readSchema(wanted.connection)
          : null;
        if (turn !== this.#turn) return false;
        this.#schema = schema;
        this.#schemaAt = startedAt;
        this.#loaded = wanted.connection;
        this.#list.show(schema);
      }
      this.#list.select(this.table);
      if (!replace || change.connection !== undefined)
        setTakoLocation(writeLocation(wanted), { replace });
      return await this.#show(wanted.tab, turn);
    } catch (error) {
      if (turn !== this.#turn) return false;
      this.#content.replaceChildren();
      this.fail(error);
      return false;
    } finally {
      if (turn === this.#turn) this.#ask.update();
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
    return this.#showData(table);
  }

  async #showData(table: Table): Promise<boolean> {
    const { connection } = this.location;
    if (!connection) return false;
    const id = JSON.stringify([connection, table.schema, table.name]);
    if (id === this.#shownData) {
      // 外している間に、表のスクロールの位置が戻っている
      this.data.grid.draw();
      return true;
    }
    this.#shownData = id;
    const isRead = await this.data.show(tableSource(connection, table));
    if (!isRead && this.#shownData === id) this.#shownData = null;
    return isRead;
  }

  /** lastAt より前に読んだ構造と行を、次に開くときに読み直す。 */
  forget(lastAt: number): void {
    if (this.#schemaAt <= lastAt) this.#loaded = null;
    if (!this.data.isFresh(lastAt)) this.#shownData = null;
  }

  /** 構造と行を読み直す。 */
  async refresh(): Promise<void> {
    try {
      await this.#readConnections();
    } catch (error) {
      this.fail(error);
      return;
    }
    this.#loaded = null;
    await this.open({}, true);
  }

  async #edit(isNew: boolean): Promise<void> {
    const current =
      this.#connections.find(
        ({ name }) => !isNew && name === this.location.connection,
      ) ?? null;
    const name = await editConnection(current);
    if (name === undefined) return;
    await this.#readConnections().catch((error) => this.fail(error));
    // 同じ名前のまま、別のデータベースに変わっていることがある
    this.query.reset(null);
    this.#loaded = null;
    await this.open(
      current && name === current.name
        ? { connection: name }
        : { connection: name, schema: null, table: null },
    );
  }
}
