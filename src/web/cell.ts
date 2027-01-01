import type { Cell } from "../messages.js";
import { copyText, element } from "./dom.js";
import { messages } from "./language.js";

/** コピーと会話に使う文字。 */
export function cellText(cell: Cell): string {
  if (cell === null) return "NULL";
  if (typeof cell !== "object") return String(cell);
  return "text" in cell ? cell.text : `\\x${cell.hex}`;
}

/** 長すぎて途中で切った値なら、元の長さを示す文。 */
export function cutNote(cell: Cell): string | null {
  if (cell === null || typeof cell !== "object") return null;
  if ("text" in cell) return messages.onlyFirst(messages.cut(cell.length));
  return cell.hex.length < cell.bytes * 2
    ? messages.onlyFirst(messages.bytes(cell.bytes))
    : null;
}

/** 値をコピーし、結果を知らせる文を返す。 */
export async function copyCell(cell: Cell): Promise<string> {
  if (!(await copyText(cell === null ? "" : cellText(cell))))
    return messages.notCopied;
  return [messages.copied, cutNote(cell)].filter(Boolean).join(" ");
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
