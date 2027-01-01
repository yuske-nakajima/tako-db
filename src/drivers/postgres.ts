import type { FieldDef } from "pg";
import type { PostgresConnection } from "../connections.js";
import type { ResultColumn } from "../messages.js";
import { type Driver, SHORT_LENGTH, unknownResult } from "./driver.js";
import { type Fetched, fetchRows, toCells } from "./postgres-rows.js";
import { readTables } from "./postgres-schema.js";
import { type Query, withSession } from "./postgres-session.js";
import { buildStatement, rename, trimStart } from "./statement.js";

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

const BEGIN_READING = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";

/** 最初のクエリのあとは、PostgreSQL が READ WRITE への切り替えを断る。 */
async function prepareReading(query: Query): Promise<void> {
  // 大きなテーブルを途中から読み始める動きを止める。分けて読むと行が重なるため
  await query(
    "SELECT set_config('bytea_output', 'hex', true), set_config('synchronize_seqscans', 'off', true)",
  );
}

export function createPostgres(connection: PostgresConnection): Driver {
  return {
    readSchema: (options = {}) =>
      withSession(connection, BEGIN_READING, options, async (query) => {
        await prepareReading(query);
        return { tables: await readTables(query) };
      }),

    read: (
      source,
      view,
      { offset, limit, maxLength = SHORT_LENGTH, ...options },
    ) =>
      withSession(connection, BEGIN_READING, options, async (query) => {
        await prepareReading(query);
        const { sql, values, names } = buildStatement(
          source,
          view,
          (index) => `$${index}`,
          "ILIKE",
        );
        let result: Fetched;
        if (/^(?:explain|show)\b/i.test(trimStart(sql))) {
          const { fields, rows } = await query(sql, values);
          const wanted = rows.slice(offset, offset + limit + 1);
          result = { fields, rows: toCells(wanted, fields, maxLength) };
        } else {
          // カーソルにできるのは、行を読む文だけ。COMMIT、SET、DO、COPY は文法の誤りになる
          await query(`DECLARE tako_db NO SCROLL CURSOR FOR\n${sql}`, values);
          if (offset > 0) await query(`MOVE FORWARD ${offset} FROM tako_db`);
          result = await fetchRows(query, "tako_db", limit + 1, maxLength);
        }
        const { fields, rows } = result;
        const page = {
          columns: await readTypes(query, fields),
          rows: rows.slice(0, limit),
          more: rows.length > limit,
        };
        return rename(page, names);
      }),

    write: (sql, options = {}) =>
      withSession(
        connection,
        "BEGIN READ WRITE",
        options,
        async (query, finish) => {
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
          // DO、CALL、TRUNCATE や、WITH の中で変えた行の数は、PostgreSQL が返さない
          const isCounted = /^(?:INSERT|UPDATE|DELETE|MERGE)$/.test(command);
          return { affected: isCounted ? rowCount : null };
        },
      ),
  };
}
