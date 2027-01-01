// @vitest-environment jsdom
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Connections } from "../../src/connections.js";
import { createHandler } from "../../src/handler.js";
import { History } from "../../src/history.js";
import type { App } from "../../src/web/pane/app.js";
import { point } from "../../src/web/pane/point.js";

const HTML = readFileSync(
  path.join(import.meta.dirname, "../../src/web/pane/index.html"),
  "utf8",
);
let server: Server;
let app: App;
let db: DatabaseSync;
let history: History;
let sent: { action: string; body: Record<string, unknown> }[];
/** 返事を画面に渡す前に待たせる。 */
let hold: ((body: Record<string, unknown>) => Promise<void> | undefined) | null;

/** 本物のサーバーにつないだ画面を作る。 */
beforeEach(async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
  const connections = new Connections(directory);
  history = new History(directory);
  const file = path.join(directory, "shop.db");
  db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE a (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE b (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO a VALUES (1, 'a1'), (2, 'a2');
    INSERT INTO b VALUES (1, 'b1');
  `);
  for (const name of ["shop", "other"])
    await connections.save(
      { kind: "sqlite", name, writable: false, file },
      null,
    );
  const handle = createHandler({
    web: { pane: "", mermaid: Buffer.from("") },
    connections,
    history,
  });
  server = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const real = globalThis.fetch;
  sent = [];
  hold = null;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({ action: address.replace("/api/", ""), body });
    // jsdom の signal は、node の fetch に渡せない
    const response = await real(`${origin}${address}`, {
      method: "POST",
      headers: { origin },
      body: String(init.body),
    });
    await hold?.(body);
    return response;
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(HTML)?.[1] ?? "";
  const { App: Created } = await import("../../src/web/pane/app.js");
  app = new Created();
  await app.start({
    connection: "shop",
    tab: "data",
    schema: null,
    table: "a",
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  db.close();
  server.closeAllConnections();
  server.close();
});

const highlight = (target: object) =>
  point(app, {
    kind: "highlight",
    target: JSON.stringify(target),
    style: "pulse",
    message: null,
  });
const cell = (row: number, column: number) =>
  document.querySelector(`#content #cell-${row}-${column}`)?.textContent;

it("URL の場所を開く", () => {
  expect(cell(1, 1)).toBe("a2");
  expect(
    document.querySelector("#tables [aria-current=true]")?.textContent,
  ).toBe("a");
});

it("遅れて届いた前のテーブルの行で、今の行を上書きしない", async () => {
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await app.refresh();
  hold = ({ source }) =>
    (source as { table?: string } | undefined)?.table === "b"
      ? blocked
      : undefined;
  const late = app.open({ table: "b" });
  await vi.waitFor(() => expect(sent.at(-1)?.body.source).toBeTruthy());
  await app.open({ table: "a" });
  release();
  await late;
  expect(cell(0, 1)).toBe("a1");
});

it("値を指すと、その値だけを囲む", async () => {
  expect(
    await highlight({ connection: "shop", table: "a", row: 2, column: "name" }),
  ).toBe(true);
  expect(app.data.grid.selected).toEqual({ row: 1, column: 1 });
  await highlight({ connection: "shop", table: "a", column: "name" });
  expect(app.location.tab).toBe("structure");
  expect(document.querySelectorAll("[data-tako-highlight]")).toHaveLength(1);
});

it("ない場所を指したら false を返す", async () => {
  for (const target of [
    { connection: "missing", table: "a" },
    { connection: "shop", table: "missing" },
    { connection: "shop", table: "a", row: 3 },
    { connection: "shop", table: "a", row: 1, column: "missing" },
    { connection: "shop", table: "a", column: "missing" },
  ])
    expect(await highlight(target), JSON.stringify(target)).toBe(false);
});

it("作ったばかりのテーブルも指せる", async () => {
  db.exec("CREATE TABLE fresh (id INTEGER PRIMARY KEY)");
  expect(await highlight({ connection: "shop", table: "fresh" })).toBe(true);
});

it("履歴にない SQL を、指し示しで動かさない", async () => {
  const sql = "SELECT name FROM a";
  const ran = () => sent.filter(({ action }) => action === "rows").length;
  const before = ran();
  expect(await highlight({ connection: "shop", sql })).toBe(false);
  expect(ran()).toBe(before);
  await history.record(
    { connection: "shop", sql, by: "claude" },
    async () => 1,
  );
  expect(await highlight({ connection: "other", sql })).toBe(false);
  expect(
    await highlight({ connection: "shop", sql, row: 2, column: "name" }),
  ).toBe(true);
  expect(app.query.result.selectedValue).toEqual({
    row: 2,
    column: "name",
    cell: "a2",
  });
});
