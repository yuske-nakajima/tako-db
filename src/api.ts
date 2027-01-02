import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { INPUTS, parse, RequestError } from "./api-inputs.js";
import {
  type Connection,
  type Connections,
  isSameDatabase,
  toInfo,
} from "./connections.js";
import { toCsv } from "./csv.js";
import { connect } from "./drivers/connect.js";
import { FULL_LENGTH } from "./drivers/driver.js";
import { quoteName } from "./drivers/statement.js";
import type { History } from "./history.js";

const MAX_EXPORTED = 100_000;
const COUNT_MS = 10_000;
const EXPORT_MS = 120_000;
/** 書き出しの依頼を覚えておく時間。 */
const TICKET_MS = 60_000;

export interface ApiParts {
  connections: Connections;
  history: History;
}

/** 画面からの依頼を受ける。書き込みの SQL を動かす経路は持たない。 */
export class Api {
  readonly #tickets = new Map<string, z.infer<typeof INPUTS.export>>();

  constructor(private readonly parts: ApiParts) {}

  #find(connection: string): Promise<Connection> {
    return this.parts.connections.find(connection);
  }

  async handle(
    action: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<unknown> {
    const { connections, history } = this.parts;
    switch (action) {
      case "connections":
        return (await connections.list()).map(toInfo);
      case "save": {
        const { connection, previous } = parse(INPUTS.save, body);
        const all = await connections.list();
        const old = all.find(({ name }) => name === previous);
        const name = await connections.save(connection, previous);
        if (!old) return {};
        // 別のデータベースに変えたら、前のデータベースの履歴で SQL を動かさせない
        if (!isSameDatabase(old, await this.#find(name)))
          await history.move(old.name, null);
        else if (old.name !== name) await history.move(old.name, name);
        return {};
      }
      case "remove": {
        const { connection } = parse(INPUTS.named, body);
        await connections.remove(connection);
        await history.move(connection, null);
        return {};
      }
      case "schema": {
        const { connection } = parse(INPUTS.named, body);
        return connect(await this.#find(connection)).readSchema({ signal });
      }
      case "rows":
        return this.#rows(parse(INPUTS.rows, body), signal);
      case "count": {
        const { connection, schema, table } = parse(INPUTS.count, body);
        const place = [schema, table]
          .flatMap((part) => (part === null ? [] : [quoteName(part)]))
          .join(".");
        const { rows } = await connect(await this.#find(connection)).read(
          { sql: `SELECT count(*) FROM ${place}` },
          {},
          { offset: 0, limit: 1, signal, timeout: COUNT_MS },
        );
        return { count: Number(rows[0]?.[0]) };
      }
      case "point": {
        const { connection, sql } = parse(INPUTS.point, body);
        return history.check(connection, sql);
      }
      case "history":
        return history.list(parse(INPUTS.named, body).connection);
      case "export": {
        const ticket = randomUUID();
        this.#tickets.set(ticket, parse(INPUTS.export, body));
        setTimeout(() => this.#tickets.delete(ticket), TICKET_MS).unref();
        return { ticket };
      }
      default:
        throw new RequestError(404, "not-found", "見つかりません");
    }
  }

  async #rows(
    {
      connection,
      source,
      view,
      record,
      full,
      ...options
    }: z.infer<typeof INPUTS.rows>,
    signal: AbortSignal,
  ) {
    const found = await this.#find(connection);
    const read = () =>
      connect(found).read(source, view, {
        ...options,
        ...(full ? { maxLength: FULL_LENGTH } : {}),
        signal,
      });
    return record && "sql" in source
      ? this.parts.history.record(
          { connection, sql: source.sql, by: "user" },
          read,
        )
      : read();
  }

  /**
   * 先に受けた依頼の結果を CSV にする。依頼は 1 度だけ使える。
   * 上限で切ったことは、ファイルの名前で伝える。
   */
  async exportCsv(
    ticket: string,
    signal: AbortSignal,
  ): Promise<{ csv: string; name: string }> {
    const wanted = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (!wanted) throw new RequestError(404, "not-found", "見つかりません");
    const driver = connect(await this.#find(wanted.connection));
    const rows = await driver.read(wanted.source, wanted.view, {
      offset: 0,
      limit: MAX_EXPORTED,
      maxLength: Number.MAX_SAFE_INTEGER,
      signal,
      timeout: EXPORT_MS,
    });
    return {
      csv: toCsv(rows),
      name: rows.more ? `result-first-${MAX_EXPORTED}-rows.csv` : "result.csv",
    };
  }
}
