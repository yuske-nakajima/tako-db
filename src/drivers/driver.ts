import type { Rows, Schema, Source, View, Written } from "../messages.js";

export interface ReadOptions {
  offset: number;
  limit: number;
  /** これより長い値を切る。省くと、一覧に出す長さにする。 */
  maxLength?: number;
  signal?: AbortSignal;
  /** 止めるまでのミリ秒。 */
  timeout?: number;
}

export type RunOptions = Pick<ReadOptions, "signal" | "timeout">;

/** データベースの種類ごとの違いを閉じ込める。足すときは、これを実装して connect() に並べる。 */
export interface Driver {
  readSchema(options?: RunOptions): Promise<Schema>;
  /** データベースの側の読み取り専用の仕組みの中で、1 つの文を読む。 */
  read(source: Source, view: View, options: ReadOptions): Promise<Rows>;
  /** 1 つの文をトランザクションで実行する。失敗か中止なら、何も変えない。 */
  write(sql: string, options?: RunOptions): Promise<Written>;
}

export const DEFAULT_TIMEOUT = 30_000;
/** 一覧に出す値の長さ。 */
export const SHORT_LENGTH = 1000;
/** 1 つの値をすべて見るときの長さ。 */
export const FULL_LENGTH = 1_000_000;

export type FailureCode =
  | "connect"
  | "query"
  | "cancelled"
  | "timeout"
  | "not-read"
  | "statements"
  | "too-large";

/** message は Claude にも見せる。接続先の情報を入れない。 */
export class DbError extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
  ) {
    super(message);
  }
}

export const notRead = () =>
  new DbError(
    "not-read",
    "Only statements that read rows can run here. Use the write tool to change data.",
  );
export const tooMany = () =>
  new DbError("statements", "Pass exactly one SQL statement.");

export const tooLarge = () =>
  new DbError(
    "too-large",
    "The result is too large. Read fewer rows or columns.",
  );

/** 確定している間に接続が切れた。変わったかどうかは、読まないとわからない。 */
export const unknownResult = () =>
  new DbError(
    "query",
    "The connection was lost while committing, so the change may or may not be saved. Read the data before trying again.",
  );

export function stopped(signal: AbortSignal | undefined): DbError {
  return signal?.aborted
    ? new DbError("cancelled", "The query was cancelled.")
    : new DbError("timeout", "The query took too long and was stopped.");
}
