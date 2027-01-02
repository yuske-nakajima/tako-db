// @vitest-environment jsdom
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { TakoViewing } from "@yuske-nakajima/tako-plugin-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connections } from "../../src/connections.js";
import { createHandler } from "../../src/handler.js";
import { History } from "../../src/history.js";
import type { App } from "../../src/web/pane/app.js";
import { point } from "../../src/web/pane/point.js";

const reports = vi.hoisted((): TakoViewing[] => []);
vi.mock("@yuske-nakajima/tako-plugin-kit", async (original) => ({
  ...(await original<object>()),
  reportTakoViewing: (viewing: TakoViewing) => reports.push(viewing),
}));

const HTML = readFileSync(
  path.join(import.meta.dirname, "../../src/web/pane/index.html"),
  "utf8",
);
let server: Server;
let app: App;
let db: DatabaseSync;
let history: History;
let sent: {
  action: string;
  body: Record<string, unknown>;
  signal: AbortSignal | null | undefined;
}[];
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
  reports.length = 0;
  hold = null;
  vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push({
      action: address.replace("/api/", ""),
      body,
      signal: init.signal,
    });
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
    pointed: false,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  db.close();
  server.closeAllConnections();
  server.close();
});

const highlight = (target: object) =>
  point(
    app,
    {
      kind: "highlight",
      target: JSON.stringify(target),
      style: "pulse",
      message: null,
    },
    () => false,
  );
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
  expect(app.query.result.selection.value).toEqual({
    row: 2,
    column: "name",
    text: "a2",
    key: {},
  });
  // 指し示しは、利用者が実行したクエリに数えない
  expect(await history.list("shop")).toMatchObject([{ by: "claude" }]);
});

const headers = () =>
  document.querySelectorAll<HTMLElement>("#content .grid-column button");
const rowsSent = () => sent.filter(({ action }) => action === "rows");
const error = () =>
  document.querySelector<HTMLElement>("#content .result .error");

it("途中でやめた接続の切り替えのあとも、前の接続のテーブルを示す", async () => {
  const late = app.open({ connection: "other", schema: null, table: null });
  await app.open({ connection: "shop", schema: null, table: "a" });
  await late;
  expect(cell(0, 1)).toBe("a1");
});

it("並べ替えと書き込みのあとでも、主キーの順の今の行を指す", async () => {
  headers()[0]?.click();
  await vi.waitFor(() => expect(headers()[0]?.textContent).toBe("id ↑"));
  headers()[0]?.click();
  await vi.waitFor(() => expect(cell(0, 1)).toBe("a2"));
  expect(app.data.selection.sort).toEqual({ column: "id", descending: true });
  db.exec("DELETE FROM a WHERE id = 1; INSERT INTO a VALUES (3, 'a3')");
  expect(
    await highlight({ connection: "shop", table: "a", row: 2, column: "name" }),
  ).toBe(true);
  expect(app.data.selection).toEqual({
    sort: null,
    filters: [],
    value: { row: 2, column: "name", text: "a3", key: { id: "3" } },
  });
});

it("並べ替えに失敗したら、前の並びのまま値を読む", async () => {
  db.prepare("UPDATE a SET name = ? WHERE id = 1").run(`1${"x".repeat(2000)}`);
  db.prepare("UPDATE a SET name = ? WHERE id = 2").run(`2${"x".repeat(2000)}`);
  await app.refresh();
  hold = ({ view, limit }) =>
    (view as { sort?: object }).sort && limit !== 1
      ? Promise.reject(new DOMException("", "AbortError"))
      : undefined;
  headers()[0]?.click();
  await vi.waitFor(() => expect(error()?.hidden).toBe(false));
  app.data.grid.select({ row: 0, column: 1 });
  document
    .querySelector("#content #cell-0-1")
    ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  const pre = () => document.querySelector("#content .value pre")?.textContent;
  await vi.waitFor(() => expect(pre()).toHaveLength(2001));
  expect(pre()).toMatch(/^1x/);
  expect(rowsSent().at(-1)?.body.view).toEqual({ key: ["id"] });
});

it("遅れて読めた値で、あとから開いた値を上書きしない", async () => {
  db.exec("UPDATE a SET name = id || printf('%.2000c', 'x')");
  await app.refresh();
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  hold = ({ offset, limit }) =>
    limit === 1 && offset === 0 ? blocked : undefined;
  const open = (row: number) => {
    app.data.grid.select({ row, column: 1 });
    document
      .querySelector(`#content #cell-${row}-1`)
      ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  };
  const pre = () => document.querySelector("#content .value pre")?.textContent;
  open(0);
  open(1);
  await vi.waitFor(() => expect(pre()).toMatch(/^2x/));
  release();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(pre()).toMatch(/^2x/);
});

it("続きを読めなくても、あとで続きを読める", async () => {
  db.exec(
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300) INSERT INTO b SELECT i + 1, 'b' || i FROM n",
  );
  hold = ({ offset }) =>
    offset === 200
      ? Promise.reject(Object.assign(new Error(""), { code: "timeout" }))
      : undefined;
  await app.open({ table: "b" });
  const { grid } = app.data;
  grid.element.scrollTop = 28 * 200;
  grid.draw();
  await vi.waitFor(() => expect(error()?.hidden).toBe(false));
  const count = rowsSent().length;
  grid.draw();
  expect(rowsSent()).toHaveLength(count);
  hold = null;
  await vi.waitFor(
    () => {
      grid.draw();
      expect(grid.rows).toHaveLength(301);
    },
    { timeout: 5000, interval: 100 },
  );
  expect(error()?.hidden).toBe(true);
});

const SQL = "SELECT name FROM a";
const byClaude = (sql: string, connection = "shop") =>
  history.add({ connection, sql, at: Date.now(), by: "claude", error: null });
const input = () =>
  document.querySelector<HTMLTextAreaElement>("#content .query textarea");

it("続けて指しても SQL を 1 度だけ動かし、Claude の変更のあとは読み直す", async () => {
  await byClaude(SQL);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const before = rowsSent().length;
  const target = { connection: "shop", sql: SQL, row: 1 };
  expect(await highlight(target)).toBe(true);
  expect(await highlight(target)).toBe(true);
  expect(rowsSent()).toHaveLength(before + 1);
  db.exec("UPDATE a SET name = 'changed' WHERE id = 1");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await byClaude("UPDATE a");
  expect(await highlight({ ...target, column: "name" })).toBe(true);
  expect(app.query.result.selection.value?.text).toBe("changed");
});

it("許した接続と違う接続で、指された SQL を動かさない", async () => {
  await byClaude(SQL);
  hold = ({ connection, sql }) =>
    connection === "shop" && sql === SQL
      ? app
          .open({ connection: "other", schema: null, table: null })
          .then(() => {})
      : undefined;
  const before = rowsSent().filter(({ body }) => body.connection === "other");
  await highlight({ connection: "shop", sql: SQL });
  expect(
    rowsSent().filter(({ body }) => body.connection === "other"),
  ).toHaveLength(before.length);
});

it("書きかけの SQL を、指し示しで消さない", async () => {
  await byClaude(SQL);
  await app.open({ tab: "query" });
  const draft = input();
  if (!draft) throw new Error("欄がない");
  draft.value = "SELECT draft";
  expect(await highlight({ connection: "shop", sql: SQL })).toBe(true);
  expect(draft.value).toBe("SELECT draft");
  expect(document.querySelector("#content .shown")?.textContent).toContain(SQL);
});

it("行を読めなかったテーブルを、指したことにしない", async () => {
  hold = ({ source }) =>
    (source as { table?: string } | undefined)?.table === "b"
      ? Promise.reject(Object.assign(new Error(""), { code: "timeout" }))
      : undefined;
  expect(await highlight({ connection: "shop", table: "b" })).toBe(false);
});

it("変えたばかりの列も指せる", async () => {
  const target = { connection: "shop", table: "a", column: "note" };
  expect(await highlight(target)).toBe(false);
  db.exec("ALTER TABLE a ADD COLUMN note TEXT");
  expect(await highlight(target)).toBe(true);
  db.exec("DROP TABLE b; CREATE TABLE b (code TEXT PRIMARY KEY)");
  db.exec("INSERT INTO b VALUES ('x')");
  await new Promise((resolve) => setTimeout(resolve, 5));
  await byClaude("CREATE TABLE b");
  expect(await highlight({ connection: "shop", table: "b", row: 1 })).toBe(
    true,
  );
  expect(app.data.selection.value).toMatchObject({ key: { code: "x" } });
});

it("打ちかけの絞り込みを、次に開いたテーブルに当てない", async () => {
  app.data.grid.toggleFilters({});
  const filter = document.querySelectorAll<HTMLInputElement>(
    "#content .grid-column input",
  )[1];
  if (!filter) throw new Error("欄がない");
  filter.value = "a2";
  filter.dispatchEvent(new InputEvent("input"));
  await app.open({ table: "b" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(cell(0, 1)).toBe("b1");
  expect(app.data.selection.filters).toEqual([]);
});

it("同じ名前の列があるクエリを並べ替えても、列の名前を変えない", async () => {
  await app.open({ tab: "query" });
  await app.query.run("SELECT id, id FROM a");
  headers()[1]?.click();
  await vi.waitFor(() => expect(headers()[1]?.textContent).toBe("id ↑"));
  expect(headers()[0]?.textContent).toBe("id");
});

it("離れたテーブルの行を、数え続けない", async () => {
  db.exec(
    "INSERT INTO b WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 500) SELECT i, 'b' FROM n",
  );
  await app.open({ table: "b" });
  const counts = sent.filter(({ action }) => action === "count");
  expect(counts).toHaveLength(1);
  expect(counts[0]?.signal?.aborted).toBe(false);
  await app.open({ table: "a" });
  expect(counts[0]?.signal?.aborted).toBe(true);
});

it("接続をすべて外したら、テーブルの一覧を消し、足し方を示す", async () => {
  for (const connection of ["shop", "other"])
    await fetch("/api/remove", {
      method: "POST",
      body: JSON.stringify({ connection }),
    });
  await app.refresh();
  expect(document.querySelector("#tables")?.textContent).toBe("No tables");
  expect(document.querySelector("#content")?.textContent).toMatch(
    /SQLite .*PostgreSQL/,
  );
});

it("読む間に利用者が移ったら、指したことにしない", async () => {
  await byClaude(SQL);
  let release = () => {};
  let blocked = Promise.resolve();
  hold = ({ source }) =>
    JSON.stringify(source) === JSON.stringify({ sql: SQL }) ||
    (source as { table?: string } | undefined)?.table === "b"
      ? blocked
      : undefined;
  for (const [target, tab] of [
    [{ connection: "shop", table: "b", row: 1 }, "query"],
    [{ connection: "shop", sql: SQL, row: 1 }, "structure"],
  ] as const) {
    // 返事が届く前に解いても、待ち続けないようにする
    blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = rowsSent().length;
    const pointed = highlight(target);
    await vi.waitFor(() => expect(rowsSent()).toHaveLength(before + 1));
    await app.open({ tab });
    release();
    expect(await pointed).toBe(false);
    expect(app.location.tab).toBe(tab);
  }
});

it("ほかの画面が足した接続も指せる。知らない接続では移らない", async () => {
  await app.open({ connection: "other", schema: null, table: "b" });
  expect(await highlight({ connection: "missing", sql: SQL })).toBe(false);
  expect(app.location).toMatchObject({ connection: "other", table: "b" });
  const file = db.location();
  await fetch("/api/save", {
    method: "POST",
    body: JSON.stringify({
      connection: { kind: "sqlite", name: "added", writable: false, file },
      previous: null,
    }),
  });
  await byClaude(SQL, "added");
  expect(await highlight({ connection: "added", sql: SQL, row: 1 })).toBe(true);
  expect(app.location.connection).toBe("added");
});

it("次のクエリを実行するとき、前のクエリをもう 1 度動かさない", async () => {
  const many =
    "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) SELECT i FROM n";
  await app.open({ tab: "query" });
  await app.query.run(many);
  expect(app.query.result.grid.rows.length).toBeGreaterThanOrEqual(200);
  const offsets = () =>
    rowsSent()
      .filter(({ body }) => JSON.stringify(body.source).includes("RECURSIVE"))
      .filter(({ body }) => body.offset === 0);
  expect(offsets()).toHaveLength(1);
  await app.query.run(SQL);
  expect(offsets()).toHaveLength(1);
});

it("PRAGMA の結果では、並べ替えと絞り込みをさせない", async () => {
  const filter = () =>
    [...document.querySelectorAll<HTMLElement>("#content .result button")].find(
      ({ textContent }) => textContent === "Filter",
    );
  await app.open({ tab: "query" });
  await app.query.run("PRAGMA table_info(a)");
  expect(headers()).toHaveLength(6);
  const areDisabled = () =>
    [...headers()].map((item) => (item as HTMLButtonElement).disabled);
  expect(new Set(areDisabled())).toEqual(new Set([true]));
  expect(filter()?.hidden).toBe(true);
  await app.query.run(SQL);
  expect(areDisabled()).toEqual([false]);
  expect(filter()?.hidden).toBe(false);
});

it("手元の接続を離れたホストに変えたら、暗号化を選ぶ", async () => {
  HTMLDialogElement.prototype.showModal = () => {};
  const { editConnection } = await import("../../src/web/pane/form.js");
  const edit = (host: string, ssl: "disable" | "require") => {
    void editConnection({
      kind: "postgresql",
      name: "team",
      writable: false,
      host,
      port: 5432,
      database: "d",
      user: "u",
      ssl,
      hasPassword: true,
    });
    const field = (name: string) =>
      document.querySelector<HTMLInputElement>(`dialog [name=${name}]`);
    const input = field("host");
    if (input) input.value = "db.example";
    input?.dispatchEvent(new Event("input"));
    const value = field("ssl")?.value;
    document.querySelector("dialog")?.remove();
    return value;
  };
  expect(edit("localhost", "disable")).toBe("require");
  // 利用者が選んだ設定は、変えない
  expect(edit("other.example", "disable")).toBe("disable");
});

it("絞り込みと並べ替えを、利用者が実行したクエリに数えない", async () => {
  await app.open({ tab: "query" });
  await app.query.run(SQL);
  const filter = [
    ...document.querySelectorAll<HTMLElement>("#content .result button"),
  ].find(({ textContent }) => textContent === "Filter");
  filter?.click();
  const input = document.querySelector<HTMLInputElement>(
    "#content .grid-column input",
  );
  if (!input) throw new Error("欄がない");
  input.value = "a2";
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  await vi.waitFor(() => expect(app.query.result.grid.rows).toHaveLength(1));
  expect(filter?.getAttribute("aria-pressed")).toBe("true");
  // 欄を閉じたら、絞り込みも解く
  filter?.click();
  await vi.waitFor(() => expect(app.query.result.grid.rows).toHaveLength(2));
  expect(filter?.getAttribute("aria-pressed")).toBe("false");
  const count = rowsSent().length;
  filter?.click();
  filter?.click();
  expect(rowsSent()).toHaveLength(count);
  expect(rowsSent().filter(({ body }) => body.record)).toHaveLength(1);
});

it("つながらない接続を指したら 1 度で諦め、別の場所を指したら待たせない", async () => {
  const schemas = () =>
    sent.filter(
      ({ action, body }) => action === "schema" && body.connection === "other",
    );
  const fail = () =>
    Promise.reject(Object.assign(new Error("down"), { code: "connect" }));
  hold = ({ connection, sql, source }) =>
    connection === "other" && sql === undefined && !source ? fail() : undefined;
  expect(await highlight({ connection: "other", table: "a" })).toBe(false);
  expect(schemas()).toHaveLength(1);

  hold = ({ connection, sql }) =>
    connection === "other" && sql === undefined
      ? new Promise((_, reject) => {
          const signal = schemas().at(-1)?.signal;
          const stop = () => reject(new DOMException("", "AbortError"));
          if (signal?.aborted) stop();
          signal?.addEventListener("abort", stop);
        })
      : undefined;
  const stuck = highlight({ connection: "other", table: "a" });
  await vi.waitFor(() => expect(schemas()).toHaveLength(2));
  app.stop();
  expect(await stuck).toBe(false);
  expect(schemas()).toHaveLength(2);
  expect(await highlight({ connection: "shop", table: "a", row: 1 })).toBe(
    true,
  );
});

it("離れたホストへの新しい接続は、暗号化を選んでおく", async () => {
  HTMLDialogElement.prototype.showModal = () => {};
  const { editConnection } = await import("../../src/web/pane/form.js");
  void editConnection(null);
  const field = (name: string) =>
    document.querySelector<HTMLInputElement>(`dialog [name=${name}]`);
  const host = field("host");
  const ssl = field("ssl");
  const type = (value: string) => {
    if (host) host.value = value;
    host?.dispatchEvent(new Event("input"));
    return ssl?.value;
  };
  expect(ssl?.value).toBe("disable");
  expect(type("db.example")).toBe("require");
  expect(type("127.0.0.1")).toBe("disable");
  if (ssl) ssl.value = "verify";
  ssl?.dispatchEvent(new Event("change"));
  expect(type("other.example")).toBe("verify");
  document.querySelector("dialog")?.remove();
});

describe("チャットに添える場所", () => {
  const attached = () => reports.at(-1)?.selection ?? null;
  const click = (row: number, column: number) =>
    document
      .querySelector(`#content #cell-${row}-${column}`)
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  const pickTable = (name: string) =>
    [...document.querySelectorAll<HTMLElement>("#tables .list button")]
      .find(({ textContent }) => textContent === name)
      ?.click();
  const A = { connection: "shop", table: "a" };

  it("開いたテーブルと、選んだ値を添える", () => {
    expect(attached()).toEqual({ label: "shop a", attributes: A, text: "" });
    click(1, 1);
    expect(attached()).toEqual({
      label: "shop a #2 name",
      attributes: { ...A, row: "2", column: "name" },
      text: 'key: {"id":"2"}\nvalue: "a2"',
    });
    pickTable("a");
    expect(attached()?.attributes).toEqual(A);
  });

  it("見せ方を替えても、読み直しても、選んだ値を保つ", async () => {
    click(1, 1);
    const count = reports.length;
    await app.open({ tab: "structure" });
    await app.open({ tab: "data" });
    await app.refresh();
    expect(reports).toHaveLength(count);
  });

  it("Claude が指した場所を添えない", async () => {
    click(1, 1);
    const count = reports.length;
    await highlight({ connection: "shop", table: "b", row: 1, column: "name" });
    await highlight({ connection: "other", table: "b" });
    await highlight({ connection: "shop", table: "missing" });
    await byClaude(SQL);
    await highlight({ connection: "shop", sql: SQL, row: 1 });
    await app.open({ tab: "structure" });
    expect(reports).toHaveLength(count);
  });

  it("Claude が指したテーブルでも、利用者が選べば添える", async () => {
    await highlight({ connection: "shop", table: "b", row: 1 });
    click(0, 1);
    expect(attached()?.attributes).toMatchObject({ table: "b", row: "1" });
    await highlight({ connection: "shop", table: "a", row: 1 });
    pickTable("a");
    expect(attached()?.attributes).toEqual(A);
    expect(app.location.pointed).toBe(false);
  });

  it("開き直したとき、Claude が指した場所なら添えず、利用者が開いた場所なら添える", async () => {
    await highlight({ connection: "shop", table: "a", row: 1 });
    expect(app.location.pointed).toBe(false);
    await highlight({ connection: "shop", table: "b", row: 1 });
    const { location } = app;
    expect(location.pointed).toBe(true);
    reports.length = 0;
    document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(HTML)?.[1] ?? "";
    const { App: Created } = await import("../../src/web/pane/app.js");
    app = new Created();
    await app.start(location);
    expect(cell(0, 1)).toBe("b1");
    expect(reports).toEqual([]);
    await app.open({ table: "a", pointed: false });
    expect(attached()?.attributes).toEqual(A);
  });

  it("実行したクエリと、その結果の値を添える", async () => {
    await app.open({ tab: "query" });
    await app.query.run(SQL);
    expect(attached()).toEqual({
      label: "shop SQL",
      attributes: { connection: "shop" },
      text: `sql: "${SQL}"`,
    });
    click(0, 0);
    expect(attached()?.attributes).toEqual({
      connection: "shop",
      row: "1",
      column: "name",
    });
  });

  it("並べ替えを添える", async () => {
    headers()[0]?.click();
    await vi.waitFor(() => expect(attached()?.text).toBe('sort: "id" ASC'));
  });

  /** 並べ替えの返事を待たせる。 */
  const holdSort = () => {
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    hold = ({ view }) =>
      (view as { sort?: object } | undefined)?.sort ? blocked : undefined;
    return () => release();
  };
  const isSorted = () =>
    vi.waitFor(() => expect(app.data.selection.sort).toBeTruthy());

  it("並べ替えを待つ間に別のテーブルを選んだら、そちらを保つ", async () => {
    const release = holdSort();
    headers()[0]?.click();
    await app.open({ tab: "structure" });
    pickTable("b");
    release();
    await isSorted();
    expect(attached()).toMatchObject({ attributes: { table: "b" }, text: "" });
  });

  it("並べ替えを待つ間に Claude が別のテーブルを指しても、並べ替えた表を添える", async () => {
    const release = holdSort();
    headers()[0]?.click();
    await highlight({ connection: "shop", table: "b", column: "name" });
    release();
    await isSorted();
    expect(attached()).toMatchObject({
      attributes: A,
      text: 'sort: "id" ASC',
    });
  });

  it("並べ替えを待つ間にクエリを実行したら、クエリを保つ", async () => {
    const release = holdSort();
    headers()[0]?.click();
    await app.open({ tab: "query" });
    await app.query.run(SQL);
    release();
    await isSorted();
    expect(attached()?.label).toBe("shop SQL");
  });

  it("並べ替えたテーブルを選び直しても、並びを添える", async () => {
    headers()[0]?.click();
    await isSorted();
    click(0, 0);
    pickTable("a");
    expect(attached()).toMatchObject({ attributes: A, text: 'sort: "id" ASC' });
  });

  it("あとからできたテーブルも、読み直したら添える", async () => {
    await app.open({ table: "fresh" });
    expect(attached()).toBeNull();
    db.exec("CREATE TABLE fresh (id INTEGER PRIMARY KEY)");
    await app.refresh();
    expect(attached()?.attributes).toMatchObject({ table: "fresh" });
  });

  it("スキーマを省いて指されても、利用者が開いたテーブルとして覚える", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (address: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.source?.schema) body.source.schema = null;
      const response = await real(address, {
        ...init,
        body: JSON.stringify(body),
      });
      if (address !== "/api/schema") return response;
      const schema = await response.json();
      for (const table of schema.tables) table.schema = "public";
      return new Response(JSON.stringify(schema), { status: 200 });
    });
    await app.refresh();
    await app.open({ schema: "public", table: "a", pointed: false });
    expect(await highlight({ connection: "shop", table: "a", row: 1 })).toBe(
      true,
    );
    expect(app.location).toMatchObject({ schema: "public", pointed: false });
    await highlight({ connection: "shop", table: "b", row: 1 });
    expect(app.location).toMatchObject({ schema: "public", pointed: true });
  });

  it("表が示しているテーブルの名前で、絞り込みを添える", async () => {
    app.data.grid.toggleFilters({});
    const filter = document.querySelectorAll<HTMLInputElement>(
      "#content .grid-column input",
    )[1];
    if (!filter) throw new Error("欄がない");
    filter.value = "a2";
    filter.dispatchEvent(new InputEvent("input"));
    await highlight({ connection: "shop", table: "b", column: "name" });
    await vi.waitFor(() =>
      expect(app.data.selection.filters).not.toHaveLength(0),
    );
    expect(attached()?.attributes).toEqual(A);
  });

  it("Claude が開いたテーブルで値を選んだら、利用者が開いた場所として覚える", async () => {
    await highlight({ connection: "shop", table: "b", row: 1 });
    click(0, 1);
    const { location } = app;
    expect(location).toMatchObject({ table: "b", pointed: false });
    pickTable("a");
    await app.open(location, true);
    expect(attached()?.attributes).toEqual({ connection: "shop", table: "b" });
  });

  it("並べ替えを待つ間に Claude が移しても、利用者が戻った場所を添える", async () => {
    const release = holdSort();
    headers()[0]?.click();
    await highlight({ connection: "shop", table: "b", column: "name" });
    release();
    await isSorted();
    await app.open({ table: "b", pointed: false });
    expect(attached()?.attributes).toMatchObject({ table: "b" });
  });

  it("並べ替えを待つ間に選ぶのをやめたら、添えない", async () => {
    await app.open({ table: null });
    await highlight({ connection: "shop", table: "a" });
    const release = holdSort();
    headers()[0]?.click();
    // jsdom は図の部品を読み込まないので、描き終わりを待たない
    void app.open({ tab: "diagram" });
    [...document.querySelectorAll<HTMLElement>("#content .bar button")]
      .find(({ textContent }) => textContent === "Show all tables")
      ?.click();
    release();
    await isSorted();
    expect(attached()).toBeNull();
  });

  it("途中で切った値と主キーに、切ったことを示す", async () => {
    db.exec("CREATE TABLE long (code TEXT PRIMARY KEY, note TEXT)");
    db.prepare("INSERT INTO long VALUES (?, ?)").run(
      "k".repeat(1200),
      "n".repeat(1500),
    );
    await app.refresh();
    pickTable("long");
    await vi.waitFor(() => expect(cell(0, 1)).toBeTruthy());
    click(0, 1);
    const lines = attached()?.text.split("\n") ?? [];
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^key: /);
    expect(lines[1]).toMatch(/^value: "n{1000}"$/);
    expect(lines[2]).toBe("cut: key value");
  });

  it("書き込みの許可だけを変えたら、添えたものを保つ", async () => {
    HTMLDialogElement.prototype.showModal = () => {};
    await app.open({ tab: "query" });
    await app.query.run(SQL);
    const count = reports.length;
    const save = async (change: (form: HTMLFormElement) => void) => {
      document
        .querySelector<HTMLElement>(
          "#toolbar [aria-label='Edit this connection']",
        )
        ?.click();
      const form = document.querySelector<HTMLFormElement>("dialog form");
      if (!form) throw new Error("欄がない");
      change(form);
      form.requestSubmit();
      await vi.waitFor(() =>
        expect(document.querySelector("dialog")).toBeNull(),
      );
      await vi.waitFor(() => expect(app.isLoaded).toBe(true));
    };
    await save((form) =>
      form.querySelector<HTMLInputElement>("[type=checkbox]")?.click(),
    );
    await vi.waitFor(() => expect(app.known.find("shop")?.writable).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reports).toHaveLength(count);
    const other = path.join(path.dirname(db.location() ?? ""), "other.db");
    new DatabaseSync(other).exec("CREATE TABLE a (id INTEGER)");
    await save((form) => {
      const file = form.querySelector<HTMLInputElement>("[name=file]");
      if (file) file.value = other;
    });
    await vi.waitFor(() => expect(attached()?.attributes).toEqual(A));
  });

  const pressRefresh = () =>
    document
      .querySelector<HTMLElement>("#toolbar [aria-label='Reload']")
      ?.click();

  it("なくなったテーブルを、読み直したあとに添えない", async () => {
    click(1, 1);
    db.exec("DROP TABLE a");
    pressRefresh();
    await vi.waitFor(() => expect(attached()).toBeNull());
  });

  it("読み直して並びが外れたら、添えた並びも外す", async () => {
    headers()[0]?.click();
    await vi.waitFor(() => expect(attached()?.text).toBe('sort: "id" ASC'));
    pressRefresh();
    await vi.waitFor(() =>
      expect(attached()).toMatchObject({ attributes: A, text: "" }),
    );
  });

  it("ほかの画面が接続先を替えたら、読み直したあとに前の値を添えない", async () => {
    click(1, 1);
    const file = path.join(path.dirname(db.location() ?? ""), "moved.db");
    new DatabaseSync(file).exec("CREATE TABLE a (id INTEGER, name TEXT)");
    await fetch("/api/save", {
      method: "POST",
      body: JSON.stringify({
        connection: { kind: "sqlite", name: "shop", writable: false, file },
        previous: "shop",
      }),
    });
    pressRefresh();
    await vi.waitFor(() =>
      expect(attached()).toMatchObject({ attributes: A, text: "" }),
    );
  });

  it("並べ替えを待つ間に選び直したクエリの値を、見せ方を替えても保つ", async () => {
    await app.open({ tab: "query" });
    await app.query.run(SQL);
    const release = holdSort();
    headers()[0]?.click();
    pickTable("b");
    await app.open({ tab: "query" });
    click(0, 0);
    release();
    await vi.waitFor(() =>
      expect(app.query.result.selection.sort).toBeTruthy(),
    );
    await app.open({ tab: "structure" });
    expect(attached()?.label).toMatch(/^shop SQL/);
  });

  it("絞り込みを打った直後にテーブルを選んだら、そちらを保つ", async () => {
    await app.open({ tab: "query" });
    await app.query.run(SQL);
    app.query.result.grid.toggleFilters({});
    const filter = document.querySelector<HTMLInputElement>(
      "#content .grid-column input",
    );
    if (!filter) throw new Error("欄がない");
    filter.value = "a2";
    filter.dispatchEvent(new InputEvent("input"));
    pickTable("b");
    await vi.waitFor(() =>
      expect(app.query.result.selection.filters).not.toHaveLength(0),
    );
    expect(attached()?.attributes).toMatchObject({ table: "b" });
  });

  it("接続を替えたら、前の接続で選んだ値を添えない", async () => {
    click(1, 1);
    const late = app.open({
      connection: "other",
      schema: null,
      table: null,
      pointed: false,
    });
    expect(attached()).toBeNull();
    await late;
    expect(attached()).toBeNull();
    pickTable("b");
    expect(attached()?.attributes).toEqual({ connection: "other", table: "b" });
  });

  it("印を付けてコピーする", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (text: string) => copied.push(text) },
    });
    click(1, 1);
    [...document.querySelectorAll<HTMLElement>("#content .result button")]
      .find(({ textContent }) => textContent === "For Claude")
      ?.click();
    await vi.waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toMatch(/^<tako plugin="db" /);
    expect(copied[0]).toContain('row="2"');
  });
});
