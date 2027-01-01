import type { Cell } from "../messages.js";

/** 1 度に返す結果の、文字数の合計の上限。超えると、メモリーが足りなくなりうる。 */
export const MAX_RESULT = 100_000_000;

const sizeOf = (cell: Cell): number => {
  if (typeof cell === "string") return cell.length;
  if (cell === null || typeof cell !== "object") return 8;
  return "text" in cell ? cell.text.length : cell.hex.length;
};

export const sizeOfRow = (row: Cell[]): number =>
  row.reduce<number>((sum, cell) => sum + sizeOf(cell), 0);
