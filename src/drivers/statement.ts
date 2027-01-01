import type { Source, View } from "../messages.js";

/** 名前を SQL に書く形にする。SQLite と PostgreSQL で同じ。 */
export const quoteName = (name: string) => `"${name.replaceAll('"', '""')}"`;

export interface Statement {
  sql: string;
  values: string[];
}

/** 引用符の中、コメント、空白と ; 、それ以外の 1 文字。 */
const TOKEN =
  /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|(\$\w*\$)[\s\S]*?\1|(?<blank>--[^\n]*|\/\*[\s\S]*?\*\/|[\s;]+)|[\s\S]/g;

/** 末尾の ; とコメントを外す。引用符の中の同じ文字は残す。 */
export function trimEnd(sql: string): string {
  let end = 0;
  for (const { 0: text, index, groups } of sql.matchAll(TOKEN))
    if (groups?.blank === undefined) end = index + text.length;
  return sql.slice(0, end);
}

/** 先頭の空白とコメントを外す。 */
export function trimStart(sql: string): string {
  for (const { index, groups } of sql.matchAll(TOKEN))
    if (groups?.blank === undefined) return sql.slice(index);
  return "";
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * 読む文を組み立てる。並べ替えと絞り込みは、元の文を包んでデータベースに任せる。
 * 利用者の SQL で包みを閉じられても、読み取り専用の 1 つの文のままなので、守りは変わらない。
 */
export function buildStatement(
  source: Source,
  { sort, key = [], filters = [] }: View,
  parameter: (index: number) => string,
  like: "LIKE" | "ILIKE",
): Statement {
  const isTable = "table" in source;
  const base = isTable
    ? `SELECT * FROM ${source.schema === null ? "" : `${quoteName(source.schema)}.`}${quoteName(source.table)}`
    : source.sql;
  if (!sort && key.length === 0 && filters.length === 0)
    return { sql: base, values: [] };
  // 末尾の ; は、包むと文の途中になる
  const inner = isTable ? base : trimEnd(base);
  const where = filters
    .map(
      ({ column }, index) =>
        `CAST(${quoteName(column)} AS TEXT) ${like} ${parameter(index + 1)} ESCAPE '\\'`,
    )
    .join(" AND ");
  const order = [
    ...(sort
      ? [`${Math.trunc(sort.column) + 1}${sort.descending ? " DESC" : ""}`]
      : []),
    ...key.map(quoteName),
  ].join(", ");
  return {
    sql: `SELECT * FROM (${inner}\n) AS source${where && ` WHERE ${where}`}${order && ` ORDER BY ${order}`}`,
    values: filters.map(({ text }) => `%${escapeLike(text)}%`),
  };
}
