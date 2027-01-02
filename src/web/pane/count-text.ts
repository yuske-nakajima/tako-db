import { messages } from "../language.js";

/**
 * 示している行の数を伝える文。
 * @param total テーブルの行の総数。数えていないか、絞り込んでいれば null
 */
export function countText(
  length: number,
  more: boolean,
  total: number | null,
): string {
  if (length === 0) return messages.noRows;
  return more && total !== null
    ? messages.rowsOf(length, total)
    : messages.rows(length, more);
}
