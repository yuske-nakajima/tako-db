import type { Duplex } from "node:stream";
import { Client, type QueryArrayConfig, type QueryArrayResult } from "pg";
import type { PostgresConnection } from "../connections.js";
import {
  DbError,
  DEFAULT_TIMEOUT,
  type RunOptions,
  stopped,
} from "./driver.js";
import { connectError, queryError } from "./postgres-errors.js";
import { limitSize } from "./postgres-size.js";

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
    // 空の文字をそのまま渡すと、pg が環境変数や ~/.pgpass のパスワードを送る
    password: () => password,
    ssl: ssl === "disable" ? false : { rejectUnauthorized: ssl === "verify" },
    application_name: "tako-db",
    connectionTimeoutMillis: CONNECT_MS,
    // 値は、PostgreSQL が示す文字のまま受け取る
    types: { getTypeParser: () => (value: string) => value },
  });
  // pg が受け取った値を文字列にする前に見る
  const wire = client.connection as unknown as {
    attachListeners: (stream: Duplex) => void;
  };
  const attach = wire.attachListeners.bind(wire);
  wire.attachListeners = (stream) => {
    limitSize(stream);
    attach(stream);
  };
  // 切れた接続は、実行中のクエリの失敗として届く。ここで受けないとプロセスが落ちる
  client.on("error", () => {});
  return client;
}

/** 接続を閉じる。サーバーが応えないときは、待たずに切る。 */
async function close(client: Client): Promise<void> {
  const timer = setTimeout(() => client.connection.stream.destroy(), CANCEL_MS);
  await client.end().catch(() => {});
  clearTimeout(timer);
}

/**
 * 実行中のクエリを、別の接続からサーバーの側で止める。
 * @param isOpen 元の接続が続いているか。切れたあとの番号は、ほかの利用者のものになりうる
 */
async function cancel(
  connection: PostgresConnection,
  pid: string,
  isOpen: () => boolean,
): Promise<void> {
  const client = createClient(connection);
  try {
    await client.connect();
    if (isOpen())
      await client.query("SELECT pg_cancel_backend($1::int)", [pid]);
  } finally {
    await close(client);
  }
}

/**
 * 仕事ごとに新しい接続で動かす。利用者の SQL が変えた接続の設定を、次に持ち越さない。
 * 確定していないトランザクションは、接続を閉じると取り消される。
 * PgBouncer のような中継は、トランザクションの間だけ同じ接続をつなぐ。設定と番号は、その中だけで扱う。
 * @param begin トランザクションを始める文
 * @param action 確定の直前に finish を呼ぶ。そのあとは中止できず、返事がないときだけ接続を切る
 */
export async function withSession<T>(
  connection: PostgresConnection,
  begin: string,
  { signal, timeout = DEFAULT_TIMEOUT }: RunOptions,
  action: (query: Query, finish: () => void) => Promise<T>,
): Promise<T> {
  if (signal?.aborted) throw stopped(signal);
  const client = createClient(connection);
  let pid: string | null = null;
  let reason: DbError | null = null;
  /** 送った文のすべて。 */
  let sent = "";
  let cutting: NodeJS.Timeout | undefined;
  let cancelling: Promise<void> | undefined;
  let isCut = false;
  let onCut = () => {};
  const closed = new Promise<void>((resolve) => {
    onCut = resolve;
  });
  const cut = () => {
    isCut = true;
    client.connection.stream.destroy();
    onCut();
  };
  const stop = () => {
    if (reason) return;
    reason = stopped(signal);
    if (pid === null) {
      cut();
      return;
    }
    cutting = setTimeout(cut, CANCEL_MS);
    cancelling = cancel(connection, pid, () => !isCut).catch(cut);
  };
  const timer = setTimeout(stop, timeout);
  signal?.addEventListener("abort", stop, { once: true });
  const finish = () => {
    if (reason) throw reason;
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    // サーバーの側の上限より長く待つ
    cutting = setTimeout(cut, timeout + CANCEL_MS * 2);
  };
  const query: Query = async (text, values = []) => {
    if (reason) throw reason;
    sent += `${text}
`;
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
      await query(begin);
      // 止める要求が届かないときに備え、サーバーの側にも上限を置く
      const { rows } = await query(
        "SELECT pg_backend_pid(), set_config('statement_timeout', $1, true)",
        [String(timeout + CANCEL_MS)],
      );
      pid = rows[0]?.[0] ?? null;
      return await action(query, finish);
    } catch (error) {
      if (error instanceof DbError) throw error;
      throw reason ?? queryError(error, connection, sent);
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    // 先に閉じると、止める要求が、同じ番号の接続を引き継いだ利用者に届く
    await Promise.race([cancelling, closed]);
    clearTimeout(cutting);
    await close(client);
  }
}
