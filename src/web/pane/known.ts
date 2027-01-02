import type { ConnectionInfo } from "../../messages.js";
import { request } from "./request.js";

/** 書き込みの許可やパスワードだけが違うなら、同じとみなす。 */
export function isSameDatabase(
  one: ConnectionInfo | null,
  other: ConnectionInfo | null,
): boolean {
  if (one?.kind === "sqlite" && other?.kind === "sqlite")
    return one.name === other.name && one.file === other.file;
  return (
    one?.kind === "postgresql" &&
    other?.kind === "postgresql" &&
    one.name === other.name &&
    one.host === other.host &&
    one.port === other.port &&
    one.database === other.database
  );
}

/** 画面が知っている接続の一覧。ほかの画面も、接続を足したり外したりする。 */
export class KnownConnections {
  items: ConnectionInfo[] = [];

  get names(): string[] {
    return this.items.map(({ name }) => name);
  }

  find(name: string | null): ConnectionInfo | null {
    return this.items.find((item) => item.name === name) ?? null;
  }

  async read(): Promise<void> {
    this.items = await request<ConnectionInfo[]>("connections");
  }

  /** 知らない名前なら、一覧を読み直して探す。 */
  async has(name: string): Promise<boolean> {
    if (!this.find(name)) await this.read();
    return this.find(name) !== null;
  }
}
