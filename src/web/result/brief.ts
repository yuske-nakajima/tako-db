import type { Rows } from "../../messages.js";

/**
 * query のツールが Claude に返した文を、表に出す行にする。
 * @returns 長すぎて途中で切られていたら、行を持たず、続きがあるとする
 */
export function readBrief(text: string): Rows {
  try {
    const { columns, rows, rowCount } = JSON.parse(text) as Omit<
      Rows,
      "more"
    > & { rowCount: number | string };
    return { columns, rows, more: rowCount !== rows.length };
  } catch {
    return { columns: [], rows: [], more: true };
  }
}
