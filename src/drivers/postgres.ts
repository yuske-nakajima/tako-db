import type { FieldDef } from "pg";
import type { PostgresConnection } from "../connections.js";
import type { Cell, ResultColumn } from "../messages.js";
import { type Driver, SHORT_LENGTH, unknownResult } from "./driver.js";
import { readTables } from "./postgres-schema.js";
import { type Query, withSession } from "./postgres-session.js";
import { buildStatement, rename, trimStart } from "./statement.js";

const BOOLEAN = 16;
const BYTEA = 17;

function toCell(value: string | null, type: number, maxLength: number): Cell {
  if (value === null) return null;
  if (type === BOOLEAN) return value === "t";
  if (type === BYTEA)
    // \x に続く 16 進数
    return {
      hex: value.slice(2, 2 + maxLength * 2),
      bytes: (value.length - 2) / 2,
    };
  return value.length > maxLength
    ? { text: value.slice(0, maxLength), length: value.length }
    : value;
}

async function readTypes(
  query: Query,
  fields: FieldDef[],
): Promise<ResultColumn[]> {
  const ids = [...new Set(fields.map(({ dataTypeID }) => dataTypeID))];
  const { rows } = await query(
    "SELECT id, format_type(id, NULL) FROM unnest($1::oid[]) AS id",
    [`{${ids.join(",")}}`],
  );
  const types = new Map(rows.map(([id, name]) => [Number(id), name ?? ""]));
  return fields.map(({ name, dataTypeID }) => ({
    name,
    type: types.get(dataTypeID) ?? "",
  }));
}

/**
 * 読み取り専用のトランザクションを始める。
 * 最初のクエリのあとは、PostgreSQL が READ WRITE への切り替えを断る。
 */
async function beginReading(query: Query): Promise<void> {
  await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  // 大きなテーブルを途中から読み始める動きを止める。分けて読むと行が重なるため
  await query(
    "SELECT set_config('bytea_output', 'hex', true), set_config('synchronize_seqscans', 'off', true)",
  );
}

export function createPostgres(connection: PostgresConnection): Driver {
  return {
    readSchema: (options = {}) =>
      withSession(connection, options, async (query) => {
        await beginReading(query);
        return { tables: await readTables(query) };
      }),

    read: (
      source,
      view,
      { offset, limit, maxLength = SHORT_LENGTH, ...options },
    ) =>
      withSession(connection, options, async (query) => {
        await beginReading(query);
        const { sql, values, names } = buildStatement(
          source,
          view,
          (index) => `$${index}`,
          "ILIKE",
        );
        let result: Awaited<ReturnType<Query>>;
        if (/^(?:explain|show)\b/i.test(trimStart(sql))) {
          result = await query(sql, values);
          result.rows = result.rows.slice(offset, offset + limit + 1);
        } else {
          // カーソルにできるのは、行を読む文だけ。COMMIT、SET、DO、COPY は文法の誤りになる
          await query(`DECLARE tako_db NO SCROLL CURSOR FOR\n${sql}`, values);
          if (offset > 0) await query(`MOVE FORWARD ${offset} FROM tako_db`);
          result = await query(`FETCH FORWARD ${limit + 1} FROM tako_db`);
        }
        const { fields, rows } = result;
        const page = {
          columns: await readTypes(query, fields),
          rows: rows
            .slice(0, limit)
            .map((row) =>
              row.map((value, index) =>
                toCell(value, fields[index]?.dataTypeID ?? 0, maxLength),
              ),
            ),
          more: rows.length > limit,
        };
        return rename(page, names);
      }),

    write: (sql, options = {}) =>
      withSession(connection, options, async (query, finish) => {
        await query("BEGIN READ WRITE");
        const { command, rowCount } = await query(sql);
        // 確定したのに、止めたと伝えることがないようにする
        finish();
        await query("COMMIT").catch((error) => {
          const { severity, code = "" } = error as {
            severity?: string;
            code?: string;
          };
          // 57P は、サーバーが接続を切った知らせ。ほかは、確定せずに取り消している
          throw severity && !code.startsWith("57P") ? error : unknownResult();
        });
        if (/^(?:INSERT|UPDATE|DELETE|MERGE)$/.test(command))
          return { affected: rowCount ?? 0 };
        // WITH の中で変えた行の数は、PostgreSQL が返さない
        return { affected: command === "SELECT" ? null : 0 };
      }),
  };
}
