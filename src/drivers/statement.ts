import type { Rows, Source, View } from "../messages.js";
import { type Dialect, trimEnd } from "./sql-tokens.js";

/** 名前を SQL に書く形にする。SQLite と PostgreSQL で同じ。 */
export const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

export interface Statement {
  sql: string;
  values: string[];
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * 読む文を組み立てる。並べ替えと絞り込みは、元の文を包んでデータベースに任せる。
 * 利用者の SQL で包みを閉じられても、読み取り専用の 1 つの文のままなので、守りは変わらない。
 */
export function buildStatement(
  source: Source,
  { sort, key = [], filters = [], columns = [] }: View,
  dialect: Dialect,
): Statement & { names?: string[] } {
  const isTable = "table" in source;
  const like = dialect === "postgresql" ? "ILIKE" : "LIKE";
  const parameter = (index: number) =>
    dialect === "postgresql" ? `$${index}` : "?";
  const base = isTable
    ? `SELECT * FROM ${source.schema === null ? "" : `${quoteName(source.schema)}.`}${quoteName(source.table)}`
    : source.sql;
  if (!sort && key.length === 0 && filters.length === 0)
    return { sql: base, values: [] };
  // 末尾の ; は、包むと文の途中になる
  const inner = isTable ? base : trimEnd(base, dialect);
  // クエリの結果には同じ名前の列がありうるので、名前を付け直してから包む
  const isRenamed = !isTable && columns.length > 0;
  const nameOf = (index: number) =>
    isRenamed ? `c${index}` : quoteName(columns[index] ?? "");
  const where = filters
    .map(
      ({ column }, index) =>
        `CAST(${nameOf(column)} AS TEXT) ${like} ${parameter(index + 1)} ESCAPE '\\'`,
    )
    .join(" AND ");
  const order = [
    ...(sort
      ? [`${Math.trunc(sort.column) + 1}${sort.descending ? " DESC" : ""}`]
      : []),
    ...key.map(quoteName),
  ].join(", ");
  const from = isRenamed
    ? `WITH tako_db_source(${columns.map((_, index) => nameOf(index)).join(", ")}) AS (${inner}\n) SELECT * FROM tako_db_source`
    : `SELECT * FROM (${inner}\n) AS source`;
  return {
    sql: `${from}${where && ` WHERE ${where}`}${order && ` ORDER BY ${order}`}`,
    values: filters.map(({ text }) => `%${escapeLike(text)}%`),
    ...(isRenamed ? { names: columns } : {}),
  };
}

/** 付け直した列の名前を、元に戻す。 */
export const rename = (rows: Rows, names: string[] | undefined): Rows =>
  names
    ? {
        ...rows,
        columns: rows.columns.map((column, index) => ({
          ...column,
          name: names[index] ?? column.name,
        })),
      }
    : rows;
