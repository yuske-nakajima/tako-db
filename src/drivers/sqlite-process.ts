/**
 * SQLite を読み書きする子プロセス。1 つの仕事を終えると終わる。
 * node:sqlite は呼び出しの間プロセスを止め、途中で中断できないため、親はこのプロセスを終わらせて止める。
 *
 * テストでは Node.js がこの TypeScript を直接動かす。ほかのファイルの値は、.ts の名前で読み込む。
 */
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { Cell, Rows, Schema, Written } from "../messages.js";
import { isPassing, NO_EFFECT } from "./lasting.ts";
import { MAX_RESULT, sizeOfRow } from "./result-size.ts";
import { trimStart } from "./sql-tokens.ts";
import { isFixed, prepare, Refused, toCell } from "./sqlite-prepare.ts";
import { readSchema } from "./sqlite-schema.ts";
import type { Statement } from "./statement.ts";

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
  | { error: "query" | Refused["code"]; message: string };

/** 書き込みの文が終わり、確定を待っている。 */
export interface Ready {
  isReady: true;
}

/** ほかのプロセスの書き込みを待つ時間。 */
const BUSY_MS = 5000;

function read(
  db: DatabaseSync,
  { sql, values, offset, limit, maxLength }: Task & { kind: "read" },
): Rows {
  const statement = prepare(db, sql, values.length > 0);
  const columns = statement.columns();
  // ATTACH、VACUUM INTO、BEGIN は読み取り専用の接続でも動くが、列を返さない
  if (columns.length === 0) throw new Refused("not-read");
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  const rows: Cell[][] = [];
  let position = 0;
  let more = false;
  let size = 0;
  for (const row of statement.iterate(...values)) {
    if (position++ < offset) continue;
    if (rows.length === limit) {
      more = true;
      break;
    }
    const cells = (row as unknown as unknown[]).map((value) =>
      toCell(value, maxLength),
    );
    size += sizeOfRow(cells);
    if (size > MAX_RESULT) throw new Refused("too-large");
    rows.push(cells);
  }
  return {
    columns: columns.map(({ name, type }) => ({ name, type: type ?? "" })),
    rows,
    more,
    ...(isFixed(sql) ? { isFixed: true } : {}),
  };
}

/** 親が止めるのをやめたことを確かめてから確定する。確定したのに、止めたと伝えることがない。 */
const askToCommit = () =>
  new Promise<void>((resolve) => {
    process.once("message", () => resolve());
    process.send?.({ isReady: true } satisfies Ready);
  });

async function write(db: DatabaseSync, sql: string): Promise<Written> {
  if (isPassing(sql)) throw new Error(NO_EFFECT);
  const count = (name: "changes" | "total_changes") =>
    Number(db.prepare(`SELECT ${name}() AS count`).get()?.count);
  db.exec("BEGIN IMMEDIATE");
  const statement = prepare(db, sql);
  // RETURNING が大きな整数を返すと、数のままでは失敗する
  statement.setReadBigInts(true);
  statement.all();
  const all = count("total_changes");
  // 行を変えない文なら、どちらも 0 のまま
  const affected = count("changes");
  await askToCommit();
  db.exec("COMMIT");
  return { affected, ...(all > affected ? { related: all - affected } : {}) };
}

function connect(
  file: string,
  readOnly: boolean,
  enableForeignKeyConstraints = true,
): DatabaseSync {
  const db = new DatabaseSync(file, {
    readOnly,
    timeout: BUSY_MS,
    enableForeignKeyConstraints,
  });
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
  // 外部キーが有効だと、DROP TABLE は先に行を消し、参照しているテーブルの行まで変える
  const isDrop =
    task.kind === "write" && /^drop\b/i.test(trimStart(task.sql, "sqlite"));
  try {
    try {
      return connect(file, readOnly, !isDrop);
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
