import {
  formatTakoReference,
  TAKO_REFERENCE_LIMIT,
  type TakoSelection,
} from "@yuske-nakajima/tako-plugin-kit";
import type { Selection } from "./selection.js";
import type { ResultSource } from "./source.js";

const PLUGIN = "db";
/** 添える値の長さ。1000 バイトのバイナリーを `\x` と 16 進数で書ける。続きは、Claude がツールで読む。 */
const MAX_VALUE = 2002;

/** 選んだテーブルか、実行したクエリ。 */
export type Place = { connection: string } & (
  | { schema: string | null; table: string }
  | { sql: string }
);

/** 表に示しているものの場所。 */
export function placeOf({ connection, source }: ResultSource): Place {
  return "sql" in source
    ? { connection, sql: source.sql }
    : { connection, schema: source.schema, table: source.table };
}

/** 選んだ場所を、Claude がツールで読み直せる形にする。接続は、名前だけを渡す。 */
export function selectionOf(
  place: Place,
  { value, sort, filters }: Selection,
): TakoSelection {
  const isTable = "table" in place;
  const entries = Object.entries({
    connection: place.connection,
    ...(isTable && place.schema !== null ? { schema: place.schema } : {}),
    ...(isTable ? { table: place.table } : {}),
    ...(value ? { row: String(value.row), column: value.column } : {}),
  });
  // 長すぎる属性が 1 つでもあると、tako は全体を受け取らない
  const fits = ([, text]: [string, string]) =>
    text.length <= TAKO_REFERENCE_LIMIT.attribute;
  const moved = entries.filter((entry) => !fits(entry));
  // 値の改行で別の項目を作らせないよう、どの行も JSON で書く
  const line = (name: string, content: unknown) =>
    `${name}: ${JSON.stringify(content)}`;
  const cut = new Set(value?.cut);
  if (value && value.text.length > MAX_VALUE) cut.add("value");
  const label = [
    place.connection,
    isTable
      ? [place.schema, place.table].filter((name) => name !== null).join(".")
      : "SQL",
    ...(value ? [`#${value.row}`, value.column] : []),
  ].join(" ");
  return {
    label: label.slice(0, TAKO_REFERENCE_LIMIT.label),
    attributes: {
      ...Object.fromEntries(entries.filter(fits)),
      ...(moved.length > 0
        ? { overflow: moved.map(([name]) => name).join(" ") }
        : {}),
    },
    text: [
      ...moved.map(([name, text]) => line(name, text)),
      ...(value && Object.keys(value.key).length > 0
        ? [line("key", value.key)]
        : []),
      ...(value ? [line("value", value.text.slice(0, MAX_VALUE))] : []),
      ...(cut.size > 0 ? [`cut: ${[...cut].join(" ")}`] : []),
      ...(sort
        ? [`${line("sort", sort.column)} ${sort.descending ? "DESC" : "ASC"}`]
        : []),
      ...filters.map(({ column, text }) => line("filter", { [column]: text })),
      // 長いと途中で切れるので、最後に置く
      ...(isTable ? [] : [line("sql", place.sql)]),
    ].join("\n"),
  };
}

/** どこのものかを示す印で囲んだ、コピーする文。 */
export function markOf({ attributes, text }: TakoSelection): string {
  return formatTakoReference({ plugin: PLUGIN, attributes, text });
}
