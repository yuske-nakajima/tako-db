import { randomUUID } from "node:crypto";
import { z } from "zod";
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

/** 1 度に返す行数。 */
const MAX_ROWS = 500;
const MAX_EXPORTED = 100_000;
const COUNT_MS = 10_000;
const EXPORT_MS = 120_000;
/** 書き出しの依頼を覚えておく時間。 */
const TICKET_MS = 60_000;

const name = z.string().min(1).max(100);
const column = z.string().max(1000);
const source = z.union([
  z.object({ table: column, schema: column.nullable() }),
  z.object({ sql: z.string().max(1_000_000) }),
]);
const view = z.object({
  sort: z
    .object({
      column: z.number().int().min(0).max(10_000),
      descending: z.boolean(),
    })
    .optional(),
  key: z.array(column).max(100).optional(),
  filters: z
    .array(
      z.object({
        column: z.number().int().min(0).max(10_000),
        text: z.string().max(10_000),
      }),
    )
    .max(100)
    .optional(),
  // 名前を付けていない式の列は、式の全体が名前になる
  columns: z.array(z.string().max(1_000_000)).max(10_000).optional(),
});
const reading = z.object({ connection: name, source, view });
const INPUTS = {
  rows: reading.extend({
    offset: z.number().int().min(0),
    limit: z.number().int().min(1).max(MAX_ROWS),
    full: z.boolean().optional(),
    /** 利用者が実行したクエリとして記録するか。 */
    record: z.boolean().optional(),
  }),
  count: z.object({
    connection: name,
    table: column,
    schema: column.nullable(),
  }),
  named: z.object({ connection: name }),
  point: z.object({ connection: name, sql: z.string().nullable() }),
  save: z.object({ connection: z.unknown(), previous: name.nullable() }),
};

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new RequestError(400, "invalid", "依頼の形が違います");
}

export interface ApiParts {
  connections: Connections;
  history: History;
}

/** 画面からの依頼を受ける。書き込みの SQL を動かす経路は持たない。 */
export class Api {
  readonly #tickets = new Map<string, z.infer<typeof reading>>();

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
        this.#tickets.set(ticket, parse(reading, body));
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

  /** 先に受けた依頼の結果を CSV にする。依頼は 1 度だけ使える。 */
  async exportCsv(ticket: string, signal: AbortSignal): Promise<string> {
    const wanted = this.#tickets.get(ticket);
    this.#tickets.delete(ticket);
    if (!wanted) throw new RequestError(404, "not-found", "見つかりません");
    const driver = connect(await this.#find(wanted.connection));
    return toCsv(
      await driver.read(wanted.source, wanted.view, {
        offset: 0,
        limit: MAX_EXPORTED,
        maxLength: Number.MAX_SAFE_INTEGER,
        signal,
        timeout: EXPORT_MS,
      }),
    );
  }
}
