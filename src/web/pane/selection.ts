import type { View } from "../../messages.js";
import { cellText, cutNote } from "../cell.js";
import type { Grid } from "../grid.js";

export interface SelectedValue {
  row: number;
  column: string;
  text: string;
  /** その行の主キーの値。 */
  key: Record<string, string>;
  /** 長いので、途中で切れているもの。 */
  cut?: ("key" | "value")[];
}

export interface Selection {
  value: SelectedValue | null;
  /** 並べ替えと絞り込み。行の番号は、この並びで数える。 */
  sort: { column: string; descending: boolean } | null;
  filters: { column: string; text: string }[];
}

export const NO_SELECTION: Selection = { value: null, sort: null, filters: [] };

export function readSelection(
  { selected, rows, columns }: Grid,
  key: string[],
  { sort, filters = [] }: View,
): Selection {
  const sorted = sort && columns[sort.column]?.name;
  const row = selected && rows[selected.row];
  const textOf = (index: number) => cellText(row?.[index] ?? null);
  const isCut = (index: number) => cutNote(row?.[index] ?? null) !== null;
  const places = key.map((name) =>
    columns.findIndex((column) => column.name === name),
  );
  const cut = [
    ...(places.some(isCut) ? (["key"] as const) : []),
    ...(selected && isCut(selected.column) ? (["value"] as const) : []),
  ];
  return {
    sort:
      sort && sorted ? { column: sorted, descending: sort.descending } : null,
    filters: filters.map(({ column, text }) => ({
      column: columns[column]?.name ?? "",
      text,
    })),
    value: selected && {
      row: selected.row + 1,
      column: columns[selected.column]?.name ?? "",
      text: textOf(selected.column),
      key: Object.fromEntries(
        key.map((name, index) => [name, textOf(places[index] ?? -1)]),
      ),
      ...(cut.length > 0 ? { cut } : {}),
    },
  };
}
