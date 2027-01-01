import {
  type ForeignKey,
  isSameTable,
  type Schema,
  type Table,
} from "../../messages.js";
import { button, element } from "../dom.js";
import { messages } from "../language.js";

export const fullName = ({
  schema,
  table,
}: {
  schema: string | null;
  table: string;
}) => (schema === null ? table : `${schema}.${table}`);

export const findTable = (
  schema: Schema | null,
  place: { schema: string | null; table: string },
) =>
  schema?.tables.find((table) =>
    isSameTable(table, place.schema, place.table),
  ) ?? null;

/** 列、索引、外部キーと、ほかのテーブルからの参照。 */
export function createStructure(
  table: Table,
  schema: Schema,
  onPick: (table: Table) => void,
): HTMLElement {
  const link = (place: { schema: string | null; table: string }) => {
    const found = findTable(schema, place);
    return found
      ? button(fullName(place), () => onPick(found), { className: "link" })
      : fullName(place);
  };
  const section = (title: string, items: HTMLElement[]) =>
    items.length === 0
      ? null
      : element(
          "section",
          {},
          element("h3", {}, title),
          element("ul", {}, ...items),
        );
  const key = (from: ForeignKey) =>
    element(
      "li",
      {},
      `${from.columns.join(", ")} → `,
      link(from),
      ` (${from.references.join(", ")})`,
    );

  const rows = table.columns.map((column) => {
    const row = element(
      "tr",
      {},
      element("td", {}, column.primaryKey > 0 ? "🔑 " : null, column.name),
      element("td", {}, column.type),
      element("td", {}, column.nullable ? "✓" : ""),
      element("td", {}, column.default ?? ""),
    );
    row.dataset.column = column.name;
    return row;
  });
  const references = schema.tables.flatMap((other) =>
    other.foreignKeys
      .filter((from) => isSameTable(table, from.schema, from.table))
      .map((from) =>
        element(
          "li",
          {},
          link({ schema: other.schema, table: other.name }),
          ` (${from.columns.join(", ")})`,
        ),
      ),
  );
  return element(
    "div",
    { className: "structure" },
    element(
      "table",
      {},
      element(
        "thead",
        {},
        element(
          "tr",
          {},
          ...[
            messages.column,
            messages.type,
            messages.nullable,
            messages.defaultValue,
          ].map((title) => element("th", {}, title)),
        ),
      ),
      element("tbody", {}, ...rows),
    ),
    section(
      messages.indexes,
      table.indexes.map(({ name, columns, unique }) =>
        element(
          "li",
          {},
          `${name} (${columns.join(", ")})${unique ? ` — ${messages.unique}` : ""}`,
        ),
      ),
    ),
    section(messages.foreignKeys, table.foreignKeys.map(key)),
    section(messages.referencedBy, references),
  );
}
