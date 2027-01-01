import { randomUUID } from "node:crypto";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { DbError } from "./drivers/driver.js";
import type { HistoryEntry } from "./messages.js";

/** 接続ごとに画面へ返す件数。 */
const MAX_SHOWN = 100;
/** これを超えたら、新しいものだけに詰める。 */
const MAX_BYTES = 1_000_000;
const MAX_KEPT = 500;

function report(error: unknown): void {
  // 履歴がまだない
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
  console.error("クエリの記録を書けません", (error as Error).name);
}

/** 実行したクエリの記録。サーバーと MCP の両方が、1 行ずつ書き足す。 */
export class History {
  #last: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string) {}

  get #file() {
    return path.join(this.directory, "history.jsonl");
  }

  async #read(): Promise<HistoryEntry[]> {
    const text = await readFile(this.#file, "utf8").catch(() => "");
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
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await appendFile(this.#file, `${JSON.stringify(entry)}\n`, {
        mode: 0o600,
      });
      await this.#trim();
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
    await this.#rewrite((entries) =>
      entries.flatMap((entry) => {
        if (entry.connection !== from) return [entry];
        return to === null ? [] : [{ ...entry, connection: to }];
      }),
    ).catch(report);
  }

  async #trim(): Promise<void> {
    const { size } = await stat(this.#file);
    if (size > MAX_BYTES)
      await this.#rewrite((entries) => entries.slice(-MAX_KEPT));
  }

  #rewrite(change: (entries: HistoryEntry[]) => HistoryEntry[]): Promise<void> {
    const next = this.#last.then(async () => {
      const sizeOf = async () => (await stat(this.#file)).size;
      const draft = `${this.#file}.${randomUUID()}`;
      // 書いている間にほかのプロセスが足した行を落とさない
      for (let size = -1; size !== (await sizeOf()); ) {
        size = await sizeOf();
        await writeFile(
          draft,
          change(await this.#read())
            .map((entry) => `${JSON.stringify(entry)}\n`)
            .join(""),
          { mode: 0o600 },
        );
      }
      await rename(draft, this.#file);
    });
    this.#last = next.catch(() => {});
    return next;
  }
}
