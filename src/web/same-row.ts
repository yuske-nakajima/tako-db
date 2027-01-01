import type { Cell, Rows } from "../messages.js";

/** 切った値は、残っている先頭と長さで比べる。 */
function isSame(shown: Cell, full: Cell | undefined): boolean {
  if (shown === null || typeof shown !== "object") return shown === full;
  if (full === null || full === undefined) return false;
  if ("hex" in shown)
    return (
      typeof full === "object" &&
      "hex" in full &&
      full.bytes === shown.bytes &&
      full.hex.startsWith(shown.hex)
    );
  const { text, length } =
    typeof full === "object" && "text" in full
      ? full
      : { text: String(full), length: String(full).length };
  return length === shown.length && text.startsWith(shown.text);
}

/**
 * 行の番号で読み直した値を取り出す。
 * 読むたびに変わる列がありうるので、主キーと、取り出す値だけを比べる。
 * @param key 主キーの列の番号
 * @returns 読んだあとに行がずれて、示している行と違えば undefined
 */
export function pickFull(
  shown: Cell[],
  { rows: [full] }: Rows,
  column: number,
  key: number[],
): Cell | undefined {
  return full &&
    [...key, column].every((index) => isSame(shown[index] ?? null, full[index]))
    ? full[column]
    : undefined;
}
