import type { DatabaseSync } from "node:sqlite";
import type { ForeignKey, Index, Schema, Table } from "../messages.js";

type Row = Record<string, string | number | null>;

type All = (sql: string, ...values: string[]) => Row[];

/** 外部キーには書いたままの名前が残る。SQLite は、大文字と小文字を区別せずに探す。 */
function findName(names: unknown[], written: unknown): string {
  const text = String(written);
  const found = names.find(
    (name) => String(name).toLowerCase() === text.toLowerCase(),
  );
  return String(found ?? text);
}

function readForeignKeys(
  all: All,
  name: string,
  tables: unknown[],
): ForeignKey[] {
  const keys = new Map<unknown, Row[]>();
  for (const row of all(
    "SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq",
    name,
  ))
    keys.set(row.id, [...(keys.get(row.id) ?? []), row]);
  return [...keys.values()].map((rows) => {
    const table = findName(tables, rows[0]?.table);
    const columns = all("SELECT name, pk FROM pragma_table_info(?)", table);
    const names = columns.map((column) => column.name);
    // 参照先の列を省いた外部キーは、参照先の主キーを指す
    const primary = columns
      .filter(({ pk }) => Number(pk) > 0)
      .sort((one, other) => Number(one.pk) - Number(other.pk));
    return {
      columns: rows.map((row) => String(row.from)),
      schema: null,
      table,
      references: rows.map((row, index) =>
        findName(names, row.to ?? primary[index]?.name ?? ""),
      ),
    };
  });
}

function readTable(
  all: All,
  name: string,
  kind: Table["kind"],
  tables: unknown[],
): Table {
  const found = all(
    "SELECT * FROM pragma_table_xinfo(?) WHERE hidden <> 1",
    name,
  );
  const hasOneKey = found.filter(({ pk }) => Number(pk) > 0).length === 1;
  // INTEGER PRIMARY KEY は行の番号そのもので、notnull が 0 でも NULL は入らない
  const isRowId = ({ pk, type }: Row) =>
    hasOneKey && Number(pk) > 0 && String(type).toUpperCase() === "INTEGER";
  const columns = found.map((column) => ({
    name: String(column.name),
    type: String(column.type),
    nullable: !column.notnull && !isRowId(column),
    primaryKey: Number(column.pk),
    default: column.dflt_value === null ? null : String(column.dflt_value),
  }));
  const indexes = all(
    "SELECT name, \"unique\" FROM pragma_index_list(?) WHERE origin <> 'pk' ORDER BY seq DESC",
    name,
  ).map(
    (index): Index => ({
      name: String(index.name),
      unique: Boolean(index.unique),
      columns: all(
        "SELECT name FROM pragma_index_info(?) ORDER BY seqno",
        String(index.name),
      ).map((column) => String(column.name ?? "(expression)")),
    }),
  );
  return {
    schema: null,
    name,
    kind,
    columns,
    indexes,
    foreignKeys: readForeignKeys(all, name, tables),
  };
}

export function readSchema(db: DatabaseSync): Schema {
  const all: All = (sql, ...values) => db.prepare(sql).all(...values) as Row[];
  const found = all(
    "SELECT name, type FROM pragma_table_list WHERE schema = 'main' AND type <> 'shadow' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
  );
  const names = found.map(({ name }) => name);
  return {
    tables: found.map((row) => {
      const name = String(row.name);
      const kind = row.type === "view" ? "view" : "table";
      try {
        return readTable(all, name, kind, names);
      } catch {
        // 元のテーブルがないビューや、モジュールのない仮想テーブルは、列を読めない
        return {
          schema: null,
          name,
          kind,
          columns: [],
          indexes: [],
          foreignKeys: [],
        };
      }
    }),
  };
}
