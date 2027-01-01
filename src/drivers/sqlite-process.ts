/**
 * SQLite を読み書きする子プロセス。1 つの仕事を終えると終わる。
 * node:sqlite は呼び出しの間プロセスを止め、途中で中断できないため、親はこのプロセスを終わらせて止める。
 *
 * テストでは Node.js がこの TypeScript を直接動かす。ほかのファイルの値を読み込めない。
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Cell, Index, Rows, Schema, Table, Written } from "../messages.js";
import type { Statement } from "./statement.js";

export type Task =
  | { kind: "schema" }
  | ({
      kind: "read";
      offset: number;
      limit: number;
      maxLength: number;
    } & Statement)
  | { kind: "write"; sql: string }
  /** 途中で終わった書き込みを取り消す。読み取り専用の接続では取り消せず、開けないままになる。 */
  | { kind: "recover" };

export interface Job {
  file: string;
  task: Task;
}

export type Answer =
  | { value: Schema | Rows | Written }
  | { error: "connect" | "query" | "not-read" | "statements"; message: string };

/** ほかのプロセスの書き込みを待つ時間。 */
const BUSY_MS = 5000;

class Refused extends Error {
  readonly code: "connect" | "not-read" | "statements";

  constructor(code: Refused["code"]) {
    super(code);
    this.code = code;
  }
}

/** node:sqlite は、2 つ目からの文を黙って捨てる。残りに文があれば断る。 */
function prepare(db: DatabaseSync, sql: string): StatementSync {
  const isBlank = (text: string) =>
    text.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\s;]/g, "") === "";
  if (isBlank(sql)) throw new Refused("statements");
  const statement = db.prepare(sql);
  const at = sql.indexOf(statement.sourceSQL);
  if (!isBlank(sql.slice(at + statement.sourceSQL.length)))
    throw new Refused("statements");
  return statement;
}

function toCell(value: unknown, maxLength: number): Cell {
  if (value instanceof Uint8Array)
    return {
      hex: Buffer.from(value.subarray(0, maxLength)).toString("hex"),
      bytes: value.length,
    };
  if (typeof value === "bigint") {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : String(value);
  }
  // 無限大は JSON で表せない
  if (typeof value === "number")
    return Number.isFinite(value) ? value : String(value);
  if (typeof value === "string")
    return value.length > maxLength
      ? { text: value.slice(0, maxLength), length: value.length }
      : value;
  return null;
}

function read(
  db: DatabaseSync,
  { sql, values, offset, limit, maxLength }: Task & { kind: "read" },
): Rows {
  const statement = prepare(db, sql);
  const columns = statement.columns();
  // ATTACH、VACUUM INTO、BEGIN は読み取り専用の接続でも動くが、列を返さない
  if (columns.length === 0) throw new Refused("not-read");
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  const rows: Cell[][] = [];
  let position = 0;
  let more = false;
  for (const row of statement.iterate(...values)) {
    if (position++ < offset) continue;
    if (rows.length === limit) {
      more = true;
      break;
    }
    rows.push(
      (row as unknown as unknown[]).map((value) => toCell(value, maxLength)),
    );
  }
  return {
    columns: columns.map(({ name, type }) => ({ name, type: type ?? "" })),
    rows,
    more,
  };
}

function write(db: DatabaseSync, sql: string): Written {
  const count = () =>
    Number(db.prepare("SELECT total_changes() AS count").get()?.count);
  db.exec("BEGIN IMMEDIATE");
  const before = count();
  prepare(db, sql).all();
  const affected = count() - before;
  db.exec("COMMIT");
  return { affected };
}

type Row = Record<string, string | number | null>;

function readTable(db: DatabaseSync, name: string, type: string): Table {
  const all = (sql: string, ...values: string[]) =>
    db.prepare(sql).all(...values) as Row[];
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
  const keys = new Map<unknown, Row[]>();
  for (const row of all(
    "SELECT * FROM pragma_foreign_key_list(?) ORDER BY id, seq",
    name,
  ))
    keys.set(row.id, [...(keys.get(row.id) ?? []), row]);
  const foreignKeys = [...keys.values()].map((rows) => {
    const table = String(rows[0]?.table);
    // 参照先の列を省いた外部キーは、参照先の主キーを指す
    const primary = all(
      "SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk",
      table,
    );
    return {
      columns: rows.map((row) => String(row.from)),
      schema: null,
      table,
      references: rows.map((row, index) =>
        String(row.to ?? primary[index]?.name ?? ""),
      ),
    };
  });
  return {
    schema: null,
    name,
    kind: type === "view" ? "view" : "table",
    columns,
    indexes,
    foreignKeys,
  };
}

function readSchema(db: DatabaseSync): Schema {
  const tables = db
    .prepare(
      "SELECT name, type FROM pragma_table_list WHERE schema = 'main' AND type <> 'shadow' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all() as Row[];
  return {
    tables: tables.map(({ name, type }) =>
      readTable(db, String(name), String(type)),
    ),
  };
}

function open({ file, task }: Job): DatabaseSync {
  try {
    const db = new DatabaseSync(file, {
      readOnly: task.kind === "schema" || task.kind === "read",
      timeout: BUSY_MS,
    });
    // 開いただけでは、データベースのファイルかどうかを確かめない
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
    return db;
  } catch {
    throw new Refused("connect");
  }
}

function run(job: Job): Answer {
  try {
    const db = open(job);
    try {
      const { task } = job;
      if (task.kind === "schema") return { value: readSchema(db) };
      if (task.kind === "read") return { value: read(db, task) };
      if (task.kind === "write") return { value: write(db, task.sql) };
      // 開いたときに、SQLite がジャーナルから取り消している
      return { value: { affected: 0 } };
    } finally {
      // 確定していない書き込みは、閉じると取り消される
      db.close();
    }
  } catch (error) {
    return error instanceof Refused
      ? { error: error.code, message: "" }
      : { error: "query", message: (error as Error).message };
  }
}

process.once("message", (job: Job) => {
  process.send?.(run(job), () => process.disconnect?.());
});
