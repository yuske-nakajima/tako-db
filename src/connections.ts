import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ConnectionInfo } from "./messages.js";

const common = {
  name: z.string().trim().min(1).max(100),
  writable: z.boolean(),
};
const sqlite = z.object({
  kind: z.literal("sqlite"),
  ...common,
  file: z
    .string()
    .min(1)
    .max(4096)
    .refine((file) => path.isAbsolute(file)),
});
const postgres = z.object({
  kind: z.literal("postgresql"),
  ...common,
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  database: z.string().min(1).max(255),
  user: z.string().min(1).max(255),
  password: z.string().max(4096),
  ssl: z.enum(["disable", "require", "verify"]),
});
const connection = z.discriminatedUnion("kind", [sqlite, postgres]);

export type Connection = z.infer<typeof connection>;
export type PostgresConnection = z.infer<typeof postgres>;

export class ConnectionError extends Error {
  constructor(
    readonly code: "not-found" | "invalid" | "exists" | "password",
    message: string,
  ) {
    super(message);
  }
}

/** パスワードを除いて、画面に見せる形にする。 */
export function toInfo(connection: Connection): ConnectionInfo {
  if (connection.kind === "sqlite") return connection;
  const { password, ...rest } = connection;
  return { ...rest, hasPassword: password !== "" };
}

/** 送り先が同じか。違えば、覚えているパスワードを使い回さない。 */
const isSameServer = (one: PostgresConnection, other: PostgresConnection) =>
  one.host === other.host &&
  one.port === other.port &&
  one.user === other.user &&
  one.ssl === other.ssl;

export function isSameDatabase(one: Connection, other: Connection): boolean {
  if (one.kind === "sqlite")
    return other.kind === "sqlite" && one.file === other.file;
  return (
    other.kind === "postgresql" &&
    one.host === other.host &&
    one.port === other.port &&
    one.database === other.database
  );
}

/** これより古い写しは、途中で終わった保存が残したもの。 */
const DRAFT_MS = 60_000;

/** 接続の情報を、本人だけが読めるファイルに置く。MCP とサーバーは、毎回ここから読む。 */
export class Connections {
  #last: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string) {}

  get #file() {
    return path.join(this.directory, "connections.json");
  }

  async list(): Promise<Connection[]> {
    let text: string;
    try {
      text = await readFile(this.#file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error("接続の一覧を読めません");
    }
    // 読めない中身をエラーに添えると、パスワードがログに出る
    try {
      return z.array(connection).parse(JSON.parse(text));
    } catch {
      throw new Error("接続の一覧の形が違います");
    }
  }

  async find(name: string): Promise<Connection> {
    const found = (await this.list()).find((item) => item.name === name);
    if (found) return found;
    throw new ConnectionError(
      "not-found",
      "No connection has that name. Call list_connections to see the names.",
    );
  }

  /**
   * 接続を足すか、previous の接続を置き換える。
   * password を省くと、送り先が同じときだけ、覚えているパスワードを使う。
   * @returns 保存した名前
   */
  async save(value: unknown, previous: string | null): Promise<string> {
    let name = "";
    await this.#change((all) => {
      const old = all.find(({ name }) => name === previous);
      if (previous !== null && !old)
        throw new ConnectionError("not-found", "接続がありません");
      const input = value as Record<string, unknown> | null;
      const isKept =
        input?.kind === "postgresql" && input.password === undefined;
      const parsed = connection.safeParse(
        isKept ? { ...input, password: "" } : input,
      );
      if (!parsed.success) {
        const field = parsed.error.issues[0]?.path.join(".") ?? "";
        throw new ConnectionError("invalid", `${field} を確かめてください`);
      }
      const next = parsed.data;
      if (isKept && next.kind === "postgresql" && old?.kind === "postgresql") {
        if (old.password !== "" && !isSameServer(old, next))
          throw new ConnectionError(
            "password",
            "パスワードを入れ直してください",
          );
        next.password = old.password;
      }
      if (all.some((item) => item !== old && item.name === next.name))
        throw new ConnectionError("exists", "同じ名前の接続があります");
      name = next.name;
      return old
        ? all.map((item) => (item === old ? next : item))
        : [...all, next];
    });
    return name;
  }

  remove(name: string): Promise<void> {
    return this.#change((all) => all.filter((item) => item.name !== name));
  }

  #change(action: (all: Connection[]) => Connection[]): Promise<void> {
    const next = this.#last.then(async () => {
      const changed = action(await this.list());
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      // 途中で終わっても、前の一覧が残るようにする
      const draft = `${this.#file}.${randomUUID()}`;
      try {
        await writeFile(draft, `${JSON.stringify(changed, null, 2)}\n`, {
          mode: 0o600,
        });
        await rename(draft, this.#file);
      } catch (error) {
        await rm(draft, { force: true });
        throw error;
      }
      await this.#removeDrafts().catch(() => {});
    });
    this.#last = next.catch(() => {});
    return next;
  }

  /** 途中で終わった保存の写しを消す。写しにはパスワードが入っている。 */
  async #removeDrafts(): Promise<void> {
    for (const name of await readdir(this.directory)) {
      if (!/^connections\.json\.[\da-f]{8}(?:-[\da-f]{4,12}){4}$/.test(name))
        continue;
      const draft = path.join(this.directory, name);
      const info = await stat(draft).catch(() => null);
      if (info && Date.now() - info.mtimeMs > DRAFT_MS)
        await rm(draft, { force: true });
    }
  }
}
