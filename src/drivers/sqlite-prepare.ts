import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { Cell } from "../messages.js";
import { cut } from "./result-size.ts";
import { trimStart } from "./sql-tokens.ts";

export class Refused extends Error {
  readonly code: "connect" | "not-read" | "statements" | "too-large";

  constructor(code: Refused["code"]) {
    super(code);
    this.code = code;
  }
}

/** ほかの文の中に書けず、包んで並べ替えられない文か。 */
export const isFixed = (sql: string) =>
  /^(?:pragma|explain)\b/i.test(trimStart(sql, "sqlite"));

/** EXPLAIN を付けても、実行の手順の中にファイルの場所が出る。 */
function isPragma(sql: string): boolean {
  const text = trimStart(sql, "sqlite");
  const explain = /^(?:explain|query|plan)\b/i.exec(text)?.[0];
  return explain
    ? isPragma(text.slice(explain.length))
    : /^pragma\b/i.test(text);
}

/**
 * node:sqlite は、2 つ目からの文を黙って捨てる。残りに文があれば断る。
 * @param hasValues 引数に渡す値があるか
 */
export function prepare(
  db: DatabaseSync,
  sql: string,
  hasValues = false,
): StatementSync {
  // ファイルの場所を返す。SQL の中では、この名前を別の書き方にできない
  if (
    /\bpragma_database_list\b/i.test(sql) ||
    (/database_list/i.test(sql) && isPragma(sql))
  )
    throw new Error("database_list is not available here.");
  // ビューとトリガーは、自分の SQL にない文を動かす。取り除く文だけは通す
  if (
    !/^drop\b/i.test(trimStart(sql, "sqlite")) &&
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE sql LIKE '%pragma\\_database\\_list%' ESCAPE '\\'",
      )
      .get()
  )
    throw new Error(
      "This database has a view or trigger that uses pragma_database_list, which is not available here. Drop it first.",
    );
  const isBlank = (text: string) =>
    text.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\s;]/g, "") === "";
  if (isBlank(sql)) throw new Refused("statements");
  const statement = db.prepare(sql);
  const at = sql.indexOf(statement.sourceSQL);
  if (!isBlank(sql.slice(at + statement.sourceSQL.length)))
    throw new Refused("statements");
  // 値のない引数は NULL になる。SQLite が値を入れて見せる文と比べて、引数があるかを調べる
  if (!hasValues && statement.expandedSQL !== statement.sourceSQL)
    throw new Error(
      "The statement has a parameter without a value. Write the value in the SQL.",
    );
  return statement;
}

export function toCell(value: unknown, maxLength: number): Cell {
  if (value instanceof Uint8Array)
    return {
      hex: Buffer.from(value.subarray(0, maxLength)).toString("hex"),
      bytes: value.length,
    };
  if (typeof value === "bigint") {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : String(value);
  }
  // 無限大は JSON で表せない
  if (typeof value === "number")
    return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string")
    return value.length > maxLength
      ? { text: cut(value, maxLength), length: value.length }
      : value;
  return null;
}
