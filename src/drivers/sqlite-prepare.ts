import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { Cell } from "../messages.js";
import { trimStart } from "./statement.ts";

export class Refused extends Error {
  readonly code: "connect" | "not-read" | "statements";

  constructor(code: Refused["code"]) {
    super(code);
    this.code = code;
  }
}

/** EXPLAIN を付けても、実行の手順の中にファイルの場所が出る。 */
function isPragma(sql: string): boolean {
  const text = trimStart(sql);
  const explain = /^(?:explain|query|plan)\b/i.exec(text)?.[0];
  return explain
    ? isPragma(text.slice(explain.length))
    : /^pragma\b/i.test(text);
}

/** node:sqlite は、2 つ目からの文を黙って捨てる。残りに文があれば断る。 */
export function prepare(db: DatabaseSync, sql: string): StatementSync {
  // ファイルの場所を返す。SQL の中では、この名前を別の書き方にできない
  if (
    /\bpragma_database_list\b/i.test(sql) ||
    (/database_list/i.test(sql) && isPragma(sql))
  )
    throw new Error("database_list is not available here.");
  const isBlank = (text: string) =>
    text.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\s;]/g, "") === "";
  if (isBlank(sql)) throw new Refused("statements");
  const statement = db.prepare(sql);
  const at = sql.indexOf(statement.sourceSQL);
  if (!isBlank(sql.slice(at + statement.sourceSQL.length)))
    throw new Refused("statements");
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
      ? { text: value.slice(0, maxLength), length: value.length }
      : value;
  return null;
}
