import type { Position } from "./grid-body.js";

/**
 * キーで移る先。移るキーでなければ null。
 * @param count 行と列の数
 */
export function movePosition(
  { key, metaKey, ctrlKey, altKey }: KeyboardEvent,
  selected: Position | null,
  page: number,
  count: Position,
): Position | null {
  const moves: Record<string, [number, number]> = {
    ArrowDown: [1, 0],
    ArrowUp: [-1, 0],
    ArrowLeft: [0, -1],
    ArrowRight: [0, 1],
    PageDown: [page, 0],
    PageUp: [-page, 0],
  };
  const move = moves[key];
  if (!move || metaKey || ctrlKey || altKey) return null;
  const { row, column } = selected ?? { row: -1, column: 0 };
  const clamp = (value: number, size: number) =>
    Math.max(0, Math.min(size - 1, value));
  return {
    row: clamp(row + move[0], count.row),
    column: clamp(column + move[1], count.column),
  };
}
