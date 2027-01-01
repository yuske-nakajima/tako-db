import { readFile } from "node:fs/promises";

const { version }: { version: string } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);

export const VERSION = version;

/** ビルドした画面の HTML を読む。スクリプトとスタイルは HTML の中に入っている。 */
export function readPage(name: "pane" | "result"): Promise<string> {
  return readFile(
    new URL(`../dist/web/${name}/index.html`, import.meta.url),
    "utf8",
  );
}

/** 画面のサーバーが返すファイル。 */
export interface WebFiles {
  pane: string;
  /** ER 図を開いたときだけ読む。大きいので、画面にまとめない。 */
  mermaid: Buffer;
}

export async function readWebFiles(): Promise<WebFiles> {
  const [pane, mermaid] = await Promise.all([
    readPage("pane"),
    readFile(new URL("./mermaid.min.js", import.meta.resolve("mermaid"))),
  ]);
  return { pane, mermaid };
}
