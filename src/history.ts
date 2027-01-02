import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { DbError } from "./drivers/driver.js";
import type { HistoryEntry } from "./messages.js";

/** 接続ごとに画面へ返す件数。 */
const MAX_SHOWN = 100;
/** これを超えたら、新しいものだけに詰める。 */
const MAX_BYTES = 1_000_000;
const MAX_KEPT = 500;
/** 詰めたあとの大きさ。上限まで残すと、書き足すたびに詰め直すことになる。 */
const KEPT_BYTES = MAX_BYTES / 2;

/** これを過ぎても外れないロックは、書いている途中で終わったプロセスが残したものとみなす。 */
const LOCK_MS = 2000;

const report = (error: unknown) =>
  console.error("クエリの記録を書けません", (error as Error).name);

/** ディレクトリは、1 つのプロセスだけが作れる。 */
const take = (lock: string) =>
  mkdir(lock).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false;
      throw error;
    },
  );

const toLine = (entry: HistoryEntry) => `${JSON.stringify(entry)}\n`;

/** 新しいものから、件数と大きさの上限まで残す。最後の 1 件は必ず残す。 */
function keepNewest(entries: HistoryEntry[]): HistoryEntry[] {
  let size = 0;
  const end = entries
    .slice(-MAX_KEPT)
    .reverse()
    .findIndex((entry, index) => {
      size += Buffer.byteLength(toLine(entry));
      return size > KEPT_BYTES && index > 0;
    });
  return entries.slice(end === -1 ? -MAX_KEPT : -end);
}

/** 実行したクエリの記録。サーバーと MCP の両方が、1 行ずつ書き足す。 */
export class History {
  #last: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string) {}

  get #file() {
    return path.join(this.directory, "history.jsonl");
  }

  async #read(): Promise<HistoryEntry[]> {
    const text = await readFile(this.#file, "utf8").catch(
      (error: NodeJS.ErrnoException) => {
        // ほかの失敗を空とみなすと、次に詰めるときに記録が消える
        if (error.code === "ENOENT") return "";
        throw error;
      },
    );
    return text.split("\n").flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as HistoryEntry] : [];
      } catch {
        // 書いている途中の行
        return [];
      }
    });
  }

  /** 新しい順に返す。同じ SQL は、最後に実行したものだけにする。 */
  async list(connection: string): Promise<HistoryEntry[]> {
    const latest = new Map<string, HistoryEntry>();
    for (const entry of (await this.#read()).reverse())
      if (entry.connection === connection && !latest.has(entry.sql))
        latest.set(entry.sql, entry);
    return [...latest.values()].slice(0, MAX_SHOWN);
  }

  /** 記録に失敗しても、クエリの結果は返す。 */
  async add(entry: HistoryEntry): Promise<void> {
    try {
      await this.#exclusive(async () => {
        await appendFile(this.#file, toLine(entry), { mode: 0o600 });
        const { size } = await stat(this.#file);
        if (size > MAX_BYTES) await this.#write(keepNewest(await this.#read()));
      });
    } catch (error) {
      report(error);
    }
  }

  /** action の成否と一緒に記録する。 */
  async record<T>(
    entry: Omit<HistoryEntry, "at" | "error">,
    action: () => Promise<T>,
  ): Promise<T> {
    const add = (error: string | null) =>
      this.add({ ...entry, at: Date.now(), error });
    try {
      const value = await action();
      await add(null);
      return value;
    } catch (error) {
      await add(error instanceof DbError ? error.message : "failed");
      throw error;
    }
  }

  /** 指し示しに要ること。SQL が 1 度でも動いたかと、Claude が最後に実行した時刻。 */
  async check(
    connection: string,
    sql: string | null,
  ): Promise<{ hasRun: boolean; lastAt: number }> {
    const entries = (await this.#read()).filter(
      (entry) => entry.connection === connection,
    );
    return {
      hasRun: entries.some((entry) => entry.sql === sql && !entry.error),
      lastAt: Math.max(
        0,
        ...entries.filter(({ by }) => by === "claude").map(({ at }) => at),
      ),
    };
  }

  /** 接続の名前が変わったら履歴も移し、接続を外したら消す。 */
  async move(from: string, to: string | null): Promise<void> {
    await this.#exclusive(async () => {
      const entries = await this.#read();
      if (!entries.some(({ connection }) => connection === from)) return;
      await this.#write(
        entries.flatMap((entry) => {
          if (entry.connection !== from) return [entry];
          return to === null ? [] : [{ ...entry, connection: to }];
        }),
      );
    }).catch(report);
  }

  async #write(entries: HistoryEntry[]): Promise<void> {
    const draft = `${this.#file}.${randomUUID()}`;
    await writeFile(draft, entries.map(toLine).join(""), { mode: 0o600 });
    await rename(draft, this.#file);
  }

  /** サーバーと MCP のプロセスが、同時に書かないようにする。 */
  #exclusive(action: () => Promise<void>): Promise<void> {
    const next = this.#last.then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const lock = `${this.#file}.lock`;
      const limit = Date.now() + LOCK_MS;
      while (!(await take(lock)) && Date.now() < limit) await setTimeout(20);
      try {
        await action();
      } finally {
        await rmdir(lock).catch(() => {});
      }
    });
    this.#last = next.catch(() => {});
    return next;
  }
}
