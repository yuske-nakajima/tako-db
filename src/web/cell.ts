import type { Cell } from "../messages.js";
import { element } from "./dom.js";
import { messages } from "./language.js";

/** コピーと会話に使う文字。 */
export function cellText(cell: Cell): string {
  if (cell === null) return "NULL";
  if (typeof cell !== "object") return String(cell);
  return "text" in cell ? cell.text : `\\x${cell.hex}`;
}

/** NULL と空文字、途中で切った値、バイナリーを見分けられる形で示す。 */
export function showCell(cell: Cell): Node {
  if (cell === null) return element("i", { className: "null" }, "NULL");
  if (cell === "") return element("i", { className: "null" }, '""');
  if (typeof cell !== "object") return document.createTextNode(String(cell));
  if ("text" in cell)
    return element(
      "span",
      {},
      `${cell.text.slice(0, 300)}… `,
      element("i", { className: "null" }, messages.cut(cell.length)),
    );
  return element(
    "span",
    {},
    `\\x${cell.hex.slice(0, 32)}${cell.bytes > 16 ? "… " : " "}`,
    element("i", { className: "null" }, messages.bytes(cell.bytes)),
  );
}

const NUMERIC = /int|numeric|decimal|real|double|float|money|serial/i;

export const isNumber = (cell: Cell, type: string) =>
  typeof cell === "number" || (cell !== null && NUMERIC.test(type));
