import type { Column, ForeignKey, Index, Table } from "../messages.js";
import type { Query } from "./postgres-session.js";

const USER_SCHEMA = "n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'";

const TABLES = `
  SELECT c.oid, n.nspname, c.relname, c.relkind IN ('v', 'm')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p', 'f', 'v', 'm') AND ${USER_SCHEMA}
  ORDER BY n.nspname, c.relname`;

const COLUMNS = `
  SELECT a.attrelid, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
    -- indkey は 0 から数え、後ろに INCLUDE の列が続く。切り出すと 1 から数える
    COALESCE(array_position((i.indkey::int2[])[0:i.indnkeyatts - 1], a.attnum), 0),
    pg_get_expr(d.adbin, d.adrelid)
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_index i ON i.indrelid = a.attrelid AND i.indisprimary
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attnum > 0 AND NOT a.attisdropped
    AND c.relkind IN ('r', 'p', 'f', 'v', 'm') AND ${USER_SCHEMA}
  ORDER BY a.attrelid, a.attnum`;

const INDEXES = `
  SELECT i.indrelid, x.relname, i.indisunique,
    json_agg(pg_get_indexdef(i.indexrelid, k.n::int, true) ORDER BY k.n)
  FROM pg_index i
  JOIN pg_class x ON x.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = x.relnamespace
  CROSS JOIN LATERAL generate_series(1, i.indnkeyatts) AS k(n)
  WHERE NOT i.indisprimary AND ${USER_SCHEMA}
  GROUP BY i.indrelid, x.relname, i.indisunique
  ORDER BY x.relname`;

const FOREIGN_KEYS = `
  SELECT f.conrelid, tn.nspname, t.relname,
    json_agg(a.attname ORDER BY k.n), json_agg(b.attname ORDER BY k.n)
  FROM pg_constraint f
  LEFT JOIN pg_constraint p ON p.oid = f.conparentid
  JOIN pg_class t ON t.oid = f.confrelid
  JOIN pg_namespace tn ON tn.oid = t.relnamespace
  JOIN pg_namespace n ON n.oid = f.connamespace
  CROSS JOIN LATERAL unnest(f.conkey, f.confkey) WITH ORDINALITY AS k(here, there, n)
  JOIN pg_attribute a ON a.attrelid = f.conrelid AND a.attnum = k.here
  JOIN pg_attribute b ON b.attrelid = f.confrelid AND b.attnum = k.there
  WHERE f.contype = 'f' AND ${USER_SCHEMA}
    -- 参照先の分割ごとに PostgreSQL が作る写しを除く
    AND p.conrelid IS DISTINCT FROM f.conrelid
  GROUP BY f.oid, f.conrelid, f.conname, tn.nspname, t.relname
  ORDER BY f.conname`;

type Row = (string | null)[];

function group<T>(rows: Row[], convert: (row: Row) => T): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = String(row[0]);
    const items = groups.get(key) ?? [];
    items.push(convert(row));
    groups.set(key, items);
  }
  return groups;
}

const names = (json: string | null | undefined): string[] =>
  JSON.parse(json ?? "[]");

export async function readTables(query: Query): Promise<Table[]> {
  const tables = (await query(TABLES)).rows;
  const columns = group(
    (await query(COLUMNS)).rows,
    ([, name, type, required, key, value]): Column => ({
      name: String(name),
      type: String(type),
      nullable: required !== "t",
      primaryKey: Number(key),
      default: value ?? null,
    }),
  );
  const indexes = group(
    (await query(INDEXES)).rows,
    ([, name, unique, members]): Index => ({
      name: String(name),
      columns: names(members),
      unique: unique === "t",
    }),
  );
  const foreignKeys = group(
    (await query(FOREIGN_KEYS)).rows,
    ([, schema, table, from, to]): ForeignKey => ({
      columns: names(from),
      schema: String(schema),
      table: String(table),
      references: names(to),
    }),
  );
  return tables.map(([id, schema, name, isView]) => ({
    schema: String(schema),
    name: String(name),
    kind: isView === "t" ? "view" : "table",
    columns: columns.get(String(id)) ?? [],
    indexes: indexes.get(String(id)) ?? [],
    foreignKeys: foreignKeys.get(String(id)) ?? [],
  }));
}
