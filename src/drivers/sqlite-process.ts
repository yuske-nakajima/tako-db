/**
 * SQLite を読み書きする子プロセス。1 つの仕事を終えると終わる。
 * node:sqlite は呼び出しの間プロセスを止め、途中で中断できないため、親はこのプロセスを終わらせて止める。
 *
 * テストでは Node.js がこの TypeScript を直接動かす。ほかのファイルの値は、.ts の名前で読み込む。
 */
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { Cell, Rows, Schema, Written } from "../messages.js";
import { readSchema } from "./sqlite-schema.ts";
import { type Statement, trimStart } from "./statement.ts";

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

/** 書き込みの文が終わり、確定を待っている。 */
export interface Ready {
  isReady: true;
}

/** ほかのプロセスの書き込みを待つ時間。 */
const BUSY_MS = 5000;

class Refused extends Error {
  readonly code: "connect" | "not-read" | "statements";

  constructor(code: Refused["code"]) {
    super(code);
    this.code = code;
  }
}

/** EXPLAIN を付けても、実行の手順の中にファイルの場所が出る。 */
function isPragma(sql: string): boolean {
  const text = trimStart(sql);
  const explain = /^(?:explain|query|plan)\b/i.exec(text)?.[0];
  return explain
    ? isPragma(text.slice(explain.length))
    : /^pragma\b/i.test(text);
}

/** node:sqlite は、2 つ目からの文を黙って捨てる。残りに文があれば断る。 */
function prepare(db: DatabaseSync, sql: string): StatementSync {
  // ファイルの場所を返す。SQL の中では、この名前を別の書き方にできない
  if (
    /\bpragma_database_list\b/i.test(sql) ||
    (/database_list/i.test(sql) && isPragma(sql))
  )
    throw new Error("database_list is not available here.");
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

/** 親が止めるのをやめたことを確かめてから確定する。確定したのに、止めたと伝えることがない。 */
const askToCommit = () =>
  new Promise<void>((resolve) => {
    process.once("message", () => resolve());
    process.send?.({ isReady: true } satisfies Ready);
  });

async function write(db: DatabaseSync, sql: string): Promise<Written> {
  const count = () =>
    Number(db.prepare("SELECT total_changes() AS count").get()?.count);
  db.exec("BEGIN IMMEDIATE");
  const before = count();
  prepare(db, sql).all();
  const affected = count() - before;
  await askToCommit();
  db.exec("COMMIT");
  return { affected };
}

function connect(file: string, readOnly: boolean): DatabaseSync {
  const db = new DatabaseSync(file, { readOnly, timeout: BUSY_MS });
  try {
    // 開いただけでは、データベースのファイルかどうかを確かめない
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** SQLITE_READONLY_ROLLBACK。途中で終わった書き込みを、読み取り専用では取り消せない。 */
const NEEDS_ROLLBACK = 776;

function open({ file, task }: Job): DatabaseSync {
  const readOnly = task.kind === "schema" || task.kind === "read";
  try {
    try {
      return connect(file, readOnly);
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== NEEDS_ROLLBACK)
        throw error;
      // 書き込める接続で開くと、SQLite がジャーナルから元に戻す
      connect(file, false).close();
      return connect(file, readOnly);
    }
  } catch {
    throw new Refused("connect");
  }
}

/** 文の実行中はこのスレッドが止まっているので、親が終わったことを別のスレッドで見張る。 */
function watchParent(): void {
  new Worker(
    `const { workerData } = require("node:worker_threads");
    setInterval(() => {
      if (process.ppid !== workerData) process.kill(process.pid, "SIGKILL");
    }, 300);`,
    { eval: true, workerData: process.ppid },
  ).unref();
}

async function run(job: Job): Promise<Answer> {
  try {
    const db = open(job);
    try {
      const { task } = job;
      if (task.kind === "schema") return { value: readSchema(db) };
      if (task.kind === "read") return { value: read(db, task) };
      if (task.kind === "write") return { value: await write(db, task.sql) };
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

process.once("message", async (job: Job) => {
  watchParent();
  process.send?.(await run(job), () => process.disconnect?.());
});
