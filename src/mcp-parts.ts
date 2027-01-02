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
/** tako は、これより長い文を途中で切って、結果の表に渡す。 */
const MAX_BRIEF = 19_000;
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

/** 受け取れる長さまでの、先頭の項目。1 つ目は必ず残す。 */
function takeFitting<T>(items: T[], limit = MAX_TEXT): T[] {
  let length = 0;
  const end = items.findIndex((item, index) => {
    length += JSON.stringify(item).length + 1;
    return length > limit && index > 0;
  });
  return end === -1 ? items : items.slice(0, end);
}

/** 件数と、先頭の一部だけにする。結果の表も、まずこれを見せる。 */
export function toBrief({ columns, rows, more, isFixed }: Rows) {
  return {
    columns,
    rows: takeFitting(
      rows.slice(0, MAX_ROWS).map((row) => row.map(shorten)),
      MAX_BRIEF - JSON.stringify(columns).length,
    ),
    rowCount: more ? `more than ${rows.length}` : rows.length,
    ...(isFixed ? { isFixed } : {}),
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
    tables: takeFitting(
      found.slice(0, MAX_TABLES).map((item) => ({
        schema: item.schema,
        name: item.name,
        kind: item.kind,
        columns: item.columns.map((column) => column.name),
      })),
    ),
    total: found.length,
  };
}
