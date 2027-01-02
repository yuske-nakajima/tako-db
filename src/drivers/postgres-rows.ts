import type { FieldDef } from "pg";
import type { Cell } from "../messages.js";
import { tooLarge } from "./driver.js";
import type { Query } from "./postgres-session.js";
import { cut, MAX_RESULT, sizeOfRow } from "./result-size.js";

const BOOLEAN = 16;
const BYTEA = 17;

/** 最初に受け取る行の数。長さがわからないうちは、少しだけ受け取る。 */
const FIRST_ROWS = 1;
/** 1 度に受け取る文字数の目安。 */
const BATCH_LENGTH = 16_000_000;

export interface Fetched {
  fields: FieldDef[];
  rows: Cell[][];
}

function toCell(value: string | null, type: number, maxLength: number): Cell {
  if (value === null) return null;
  if (type === BOOLEAN) return value === "t";
  if (type === BYTEA)
    // \x に続く 16 進数
    return {
      hex: cut(value.slice(2), maxLength * 2),
      bytes: (value.length - 2) / 2,
    };
  return value.length > maxLength
    ? { text: cut(value, maxLength), length: value.length }
    : value;
}

export const toCells = (
  rows: (string | null)[][],
  fields: FieldDef[],
  maxLength: number,
): Cell[][] =>
  rows.map((row) =>
    row.map((value, index) =>
      toCell(value, fields[index]?.dataTypeID ?? 0, maxLength),
    ),
  );

/**
 * カーソルから count 行まで読む。
 * 値は切る前の長さで届くので、長さに合わせて 1 度に受け取る行を減らし、メモリーを使いすぎない。
 */
export async function fetchRows(
  query: Query,
  cursor: string,
  count: number,
  maxLength: number,
): Promise<Fetched> {
  const cells: Cell[][] = [];
  let size = FIRST_ROWS;
  let longest = 1;
  let total = 0;
  while (true) {
    const wanted = Math.min(size, count - cells.length);
    const { fields, rows } = await query(
      `FETCH FORWARD ${wanted} FROM ${cursor}`,
    );
    for (const row of toCells(rows, fields, maxLength)) {
      total += sizeOfRow(row);
      cells.push(row);
    }
    if (total > MAX_RESULT) throw tooLarge();
    if (rows.length < wanted || cells.length >= count)
      return { fields, rows: cells };
    for (const row of rows)
      longest = Math.max(
        longest,
        row.reduce((sum, value) => sum + (value?.length ?? 0), 0),
      );
    size = Math.max(1, Math.min(size * 8, Math.floor(BATCH_LENGTH / longest)));
  }
}
