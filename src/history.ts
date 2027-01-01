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

/** 実行したクエリの記録。サーバーと MCP の両方が、1 行ずつ書き足す。 */
export class History {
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
      console.error("クエリの記録を書けません", (error as Error).name);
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

  /** 接続の名前が変わったら履歴も移し、接続を外したら消す。 */
  async move(from: string, to: string | null): Promise<void> {
    const entries = await this.#read();
    if (!entries.some(({ connection }) => connection === from)) return;
    await this.#write(
      entries.flatMap((entry) => {
        if (entry.connection !== from) return [entry];
        return to === null ? [] : [{ ...entry, connection: to }];
      }),
    );
  }

  async #trim(): Promise<void> {
    const { size } = await stat(this.#file);
    if (size > MAX_BYTES)
      await this.#write((await this.#read()).slice(-MAX_KEPT));
  }

  async #write(entries: HistoryEntry[]): Promise<void> {
    const draft = `${this.#file}.${process.pid}`;
    await writeFile(
      draft,
      entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
      { mode: 0o600 },
    );
    await rename(draft, this.#file);
  }
}
