import type { CallToolResult } from "@modelcontextprotocol/server";
import { ConnectionError } from "./connections.js";
import { DbError } from "./drivers/driver.js";
import type { Cell, Rows, Schema } from "./messages.js";

/** 件数を数える上限。 */
export const MAX_COUNTED = 1000;
const MAX_ROWS = 50;
const MAX_TABLES = 200;
/** Claude Code が 1 度に受け取れる長さに収める。 */
const MAX_TEXT = 32 * 1024;
const MAX_CELL = 200;

/** 誤りは、エージェントが直せるよう理由を返す。 */
export async function answer(
  action: () => Promise<object>,
): Promise<CallToolResult> {
  try {
    return {
      content: [{ type: "text", text: JSON.stringify(await action()) }],
    };
  } catch (error) {
    const isKnown =
      error instanceof DbError ||
      error instanceof ConnectionError ||
      (error as Error).constructor === Error;
    return {
      isError: true,
      content: [
        {
          type: "text",
          // ほかのエラーの文には、ファイルの場所などが入りうる
          text: isKnown ? (error as Error).message : "The tool failed.",
        },
      ],
    };
  }
}

function shorten(cell: Cell): Cell {
  if (typeof cell === "string" && cell.length > MAX_CELL)
    return { text: cell.slice(0, MAX_CELL), length: cell.length };
  if (cell === null || typeof cell !== "object") return cell;
  return "text" in cell
    ? { ...cell, text: cell.text.slice(0, MAX_CELL) }
    : { ...cell, hex: cell.hex.slice(0, 64) };
}

/** 件数と、先頭の一部だけにする。残りは画面で見られる。 */
export function toBrief({ columns, rows, more }: Rows) {
  const shown: Cell[][] = [];
  let length = 0;
  for (const row of rows.slice(0, MAX_ROWS)) {
    const short = row.map(shorten);
    length += JSON.stringify(short).length;
    if (length > MAX_TEXT && shown.length > 0) break;
    shown.push(short);
  }
  return {
    columns,
    rows: shown,
    rowCount: more ? `more than ${rows.length}` : rows.length,
  };
}

export function describeTables(
  { tables }: Schema,
  {
    table,
    schema,
    name = "",
  }: { table?: string; schema?: string; name?: string },
): object {
  const wanted = name.toLowerCase();
  const found = tables.filter(
    (item) =>
      (table === undefined || item.name === table) &&
      (schema === undefined || item.schema === schema) &&
      item.name.toLowerCase().includes(wanted),
  );
  if (table !== undefined) {
    if (found.length === 0)
      throw new Error("No table has that name. Call get_schema without table.");
    return { tables: found };
  }
  return {
    tables: found.slice(0, MAX_TABLES).map((item) => ({
      schema: item.schema,
      name: item.name,
      kind: item.kind,
      columns: item.columns.map((column) => column.name),
    })),
    total: found.length,
  };
}
