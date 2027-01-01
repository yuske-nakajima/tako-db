import { Client, type QueryArrayConfig, type QueryArrayResult } from "pg";
import type { PostgresConnection } from "../connections.js";
import {
  DbError,
  DEFAULT_TIMEOUT,
  type RunOptions,
  stopped,
} from "./driver.js";

const CONNECT_MS = 10_000;
/** 止める要求を送ってから、接続ごと切るまでの時間。 */
const CANCEL_MS = 3000;

export type Query = (
  text: string,
  values?: string[],
) => Promise<QueryArrayResult<(string | null)[]>>;

function createClient(connection: PostgresConnection): Client {
  const { host, port, database, user, password, ssl } = connection;
  const client = new Client({
    host,
    port,
    database,
    user,
    password,
    ssl: ssl === "disable" ? false : { rejectUnauthorized: ssl === "verify" },
    application_name: "tako-db",
    connectionTimeoutMillis: CONNECT_MS,
    // 値は、PostgreSQL が示す文字のまま受け取る
    types: { getTypeParser: () => (value: string) => value },
  });
  // 切れた接続は、実行中のクエリの失敗として届く。ここで受けないとプロセスが落ちる
  client.on("error", () => {});
  return client;
}

const codeOf = (error: unknown) =>
  String((error as { code?: unknown } | null)?.code ?? "");

/** 元の文には、ホスト、ユーザー、データベースの名前が入る。 */
function connectError(error: unknown): DbError {
  const reason = (() => {
    switch (codeOf(error)) {
      case "28P01":
      case "28000":
        return "The server rejected the sign-in.";
      case "3D000":
        return "The database does not exist.";
      case "53300":
        return "The server has too many connections.";
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return "The host was not found.";
      case "ECONNREFUSED":
        return "The server refused the connection.";
      default:
        return /ssl|certificate/i.test((error as Error).message)
          ? "The SSL setting does not match the server."
          : "The server did not answer.";
    }
  })();
  return new DbError("connect", `Could not connect. ${reason}`);
}

/** データベースのエラーの文から、接続先の情報を消す。 */
function queryError(error: unknown, connection: PostgresConnection): DbError {
  const { host, user, password } = connection;
  const message = [password, host, user]
    .filter((word) => word !== "")
    .reduce(
      (text, word) => {
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return text.replace(
          new RegExp(`(?<![\\w])${escaped}(?![\\w])`, "g"),
          "***",
        );
      },
      (error as Error).message,
    );
  return new DbError("query", message);
}

/** 実行中のクエリを、別の接続からサーバーの側で止める。 */
async function cancel(
  connection: PostgresConnection,
  pid: string,
): Promise<void> {
  const client = createClient(connection);
  try {
    await client.connect();
    await client.query("SELECT pg_cancel_backend($1::int)", [pid]);
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * 仕事ごとに新しい接続で動かす。利用者の SQL が変えた接続の設定を、次に持ち越さない。
 * 確定していないトランザクションは、接続を閉じると取り消される。
 * @param action finish を呼んだあとは、中止と時間切れで止めない
 */
export async function withSession<T>(
  connection: PostgresConnection,
  { signal, timeout = DEFAULT_TIMEOUT }: RunOptions,
  action: (query: Query, finish: () => void) => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw stopped(signal);
  const client = createClient(connection);
  let pid: string | null = null;
  let reason: DbError | null = null;
  let cutting: NodeJS.Timeout | undefined;
  const cut = () => client.connection.stream.destroy();
  const stop = () => {
    if (reason) return;
    reason = stopped(signal);
    if (pid === null) {
      cut();
      return;
    }
    cutting = setTimeout(cut, CANCEL_MS);
    cancel(connection, pid).catch(cut);
  };
  const timer = setTimeout(stop, timeout);
  signal?.addEventListener("abort", stop, { once: true });
  const finish = () => {
    if (reason) throw reason;
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  };
  const query: Query = async (text, values = []) => {
    if (reason) throw reason;
    const config: QueryArrayConfig & { queryMode: "extended" } = {
      text,
      values,
      rowMode: "array",
      // 1 度に 1 つの文だけを受け付けるプロトコル
      queryMode: "extended",
    };
    return client.query<(string | null)[]>(config);
  };
  try {
    try {
      await client.connect();
    } catch (error) {
      throw reason ?? connectError(error);
    }
    try {
      // 止める要求が届かないときに備え、サーバーの側にも上限を置く
      await query("SELECT set_config('statement_timeout', $1, false)", [
        String(timeout + CANCEL_MS),
      ]);
      pid = (await query("SELECT pg_backend_pid()")).rows[0]?.[0] ?? null;
      return await action(query, finish);
    } catch (error) {
      if (error instanceof DbError) throw error;
      throw reason ?? queryError(error, connection);
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(cutting);
    signal?.removeEventListener("abort", stop);
    await client.end().catch(() => {});
  }
}
