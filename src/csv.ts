import type { Cell, Rows } from "./messages.js";

const NUMBER = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;

/** NULL は空、空文字は "" と書き分ける。表計算ソフトが式として扱う文字には ' を付ける。 */
export function csvCell(cell: Cell): string {
  if (cell === null) return "";
  if (typeof cell === "number" || typeof cell === "boolean")
    return String(cell);
  const text =
    typeof cell === "string"
      ? cell
      : "text" in cell
        ? cell.text
        : `\\x${cell.hex}`;
  const safe =
    /^[=+\-@\t\r\n]/.test(text) && !NUMBER.test(text) ? `'${text}` : text;
  return safe === "" || /[",\r\n]|^\s|\s$/.test(safe)
    ? `"${safe.replaceAll('"', '""')}"`
    : safe;
}

/** 表計算ソフトが文字の種類を見分けられるよう、BOM を付ける。 */
export function toCsv({ columns, rows }: Rows): string {
  const lines = [
    columns.map(({ name }) => csvCell(name)),
    ...rows.map((row) => row.map(csvCell)),
  ];
  return `\uFEFF${lines.map((line) => `${line.join(",")}\r\n`).join("")}`;
}
