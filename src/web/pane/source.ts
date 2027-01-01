import type { Cell, Source, Table, View } from "../../messages.js";
import { element } from "../dom.js";
import type { Position } from "../grid.js";
import { pickFull } from "../same-row.js";
import { readRows, request } from "./request.js";

/** 表に示すもの。 */
export interface ResultSource {
  connection: string;
  source: Source;
  /** 行を 1 つに決める列。 */
  key: string[];
  record: boolean;
}

export const tableSource = (
  connection: string,
  table: Table,
): ResultSource => ({
  connection,
  source: { table: table.name, schema: table.schema },
  key: table.columns
    .filter(({ primaryKey }) => primaryKey > 0)
    .sort((one, other) => one.primaryKey - other.primaryKey)
    .map(({ name }) => name),
  record: false,
});

/** 一覧で切った値は、その行だけを読み直す。 */
export async function readFull(
  { connection, source, key }: ResultSource,
  view: View,
  { row, column }: Position,
  shown: Cell[],
): Promise<Cell> {
  const cell = shown[column] ?? null;
  if (cell === null || typeof cell !== "object") return cell;
  const page = await readRows({
    connection,
    source,
    view,
    offset: row,
    limit: 1,
    full: true,
  });
  const full = pickFull(
    shown,
    page,
    column,
    key.map((name) => page.columns.findIndex((item) => item.name === name)),
  );
  if (full === undefined)
    throw Object.assign(new Error("行が変わっています"), { code: "moved" });
  return full;
}

/** tako の枠はダウンロードを許さないので、新しいタブで受け取る。 */
export async function exportCsv(
  { connection, source }: ResultSource,
  view: View,
): Promise<void> {
  const { ticket } = await request<{ ticket: string }>("export", {
    connection,
    source,
    view,
  });
  const link = element("a");
  link.href = `/export/${ticket}`;
  link.target = "_blank";
  link.rel = "noopener";
  link.click();
}
