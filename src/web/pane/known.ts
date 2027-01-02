import type { ConnectionInfo } from "../../messages.js";
import { request } from "./request.js";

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
