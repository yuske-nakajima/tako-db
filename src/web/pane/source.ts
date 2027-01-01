import type { Cell, Source, View } from "../../messages.js";
import { element } from "../dom.js";
import type { Position } from "../grid.js";
import { readRows, request } from "./request.js";

/** 表に示すもの。 */
export interface ResultSource {
  connection: string;
  source: Source;
  /** 行を 1 つに決める列。 */
  key: string[];
  record: boolean;
}

/** 一覧で切った値は、その行だけを読み直す。 */
export async function readFull(
  { connection, source }: ResultSource,
  view: View,
  { row, column }: Position,
  cell: Cell,
): Promise<Cell> {
  if (cell === null || typeof cell !== "object") return cell;
  const { rows } = await readRows({
    connection,
    source,
    view,
    offset: row,
    limit: 1,
    full: true,
  });
  return rows[0]?.[column] ?? null;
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
