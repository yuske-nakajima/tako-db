import { chmodSync, mkdirSync, mkdtempSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, it } from "vitest";
import { Api } from "../src/api.js";
import { Connections } from "../src/connections.js";
import { History } from "../src/history.js";

const { signal } = new AbortController();
let api: Api;
let history: History;
let file: string;
let directory: string;

const save = (name: string, previous: string | null) =>
  api.handle(
    "save",
    {
      connection: { kind: "sqlite", name, writable: false, file },
      previous,
    },
    signal,
  );
const sqls = async (name: string) =>
  (await history.list(name)).map(({ sql }) => sql);

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
  file = path.join(directory, "shop.db");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE t (x)");
  db.prepare("INSERT INTO t VALUES (?)").run("x".repeat(1_500_000));
  db.close();
  history = new History(directory);
  api = new Api({ connections: new Connections(directory), history });
  await save("shop", null);
  await save("other", null);
  for (const connection of ["shop", "other"])
    await history.add({
      connection,
      sql: `SELECT '${connection}'`,
      at: 1,
      by: "user",
      error: null,
    });
});

it("接続の名前を変えても、履歴が付いてくる", async () => {
  await save("new name", "shop");
  expect(await sqls("new name")).toEqual(["SELECT 'shop'"]);
  expect(await sqls("shop")).toEqual([]);
  expect(await sqls("other")).toEqual(["SELECT 'other'"]);
});

it("同じ名前のまま別のデータベースに変えたら、履歴を消す", async () => {
  file = `${file}.other`;
  await save("shop", "shop");
  expect(await sqls("shop")).toEqual([]);
  expect(await sqls("other")).toEqual(["SELECT 'other'"]);
});

it("外した接続の履歴を、同じ名前の別の接続に見せない", async () => {
  await api.handle("remove", { connection: "shop" }, signal);
  await save("shop", null);
  expect(await sqls("shop")).toEqual([]);
  expect(await sqls("other")).toEqual(["SELECT 'other'"]);
});

it("CSV では、長い値を切らない", async () => {
  const { ticket } = (await api.handle(
    "export",
    { connection: "shop", source: { table: "t", schema: null }, view: {} },
    signal,
  )) as { ticket: string };
  const { csv, name } = await api.exportCsv(ticket, signal);
  expect(csv.length).toBeGreaterThan(1_500_000);
  expect(name).toBe("result.csv");
});

it("途中までの CSV は、ファイルの名前でわかる", async () => {
  const { ticket } = (await api.handle(
    "export",
    {
      connection: "shop",
      source: {
        sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100001) SELECT i FROM n",
      },
      view: {},
    },
    signal,
  )) as { ticket: string };
  const { csv, name } = await api.exportCsv(ticket, signal);
  expect(csv.trimEnd().split("\r\n")).toHaveLength(100_001);
  expect(name).toBe("result-first-100000-rows.csv");
});

it("長い SQL が続いても、記録を大きくしすぎない", async () => {
  const log = path.join(directory, "history.jsonl");
  for (let index = 0; index < 25; index++)
    await history.add({
      connection: "shop",
      sql: `${index} ${"あ".repeat(30_000)}`,
      at: index,
      by: "claude",
      error: null,
    });
  expect(statSync(log).size).toBeLessThan(1_100_000);
  const kept = await sqls("shop");
  expect(kept[0]).toMatch(/^24 /);
  expect(kept.length).toBeGreaterThan(3);
  await history.add({
    connection: "shop",
    sql: "x".repeat(1_500_000),
    at: 99,
    by: "claude",
    error: null,
  });
  expect(await sqls("shop")).toHaveLength(1);
});

it("名前の長い列がある結果も、絞り込める", async () => {
  const long = `1 /* ${"x".repeat(1200)} */ + 1`;
  const page = await api.handle(
    "rows",
    {
      connection: "shop",
      source: { sql: `SELECT ${long}` },
      view: { filters: [{ column: 0, text: "2" }], columns: [long] },
      offset: 0,
      limit: 10,
    },
    signal,
  );
  expect(page).toMatchObject({ columns: [{ name: long }], rows: [[2]] });
});

it("同時に名前を変えて記録しても、履歴を落とさない", async () => {
  const add = (sql: string) =>
    history.add({ connection: "other", sql, at: 2, by: "user", error: null });
  await Promise.all([
    save("new name", "shop"),
    ...Array.from({ length: 50 }, (_, index) => add(`SELECT ${index}`)),
    history.move("other", "moved"),
  ]);
  expect(await sqls("new name")).toEqual(["SELECT 'shop'"]);
  const all = [...(await sqls("other")), ...(await sqls("moved"))];
  expect(all).toHaveLength(51);
});

it("2 つのプロセスが同時に書いても、履歴を落とさない", async () => {
  const other = new History(directory);
  const add = (target: History, sql: string) =>
    target.add({ connection: "other", sql, at: 2, by: "user", error: null });
  await Promise.all(
    Array.from({ length: 20 }, async (_, index) => {
      await add(other, `SELECT ${index}`);
      await history.move(
        index % 2 ? "shop" : "store",
        index % 2 ? "store" : "shop",
      );
    }),
  );
  expect(await sqls("other")).toHaveLength(21);
});

it("残ったロックがあっても、記録を続ける", async () => {
  mkdirSync(path.join(directory, "history.jsonl.lock"));
  await history.move("shop", "store");
  expect(await sqls("store")).toHaveLength(1);
});

it("あとで失敗した SQL も、1 度動いていれば指し示せる", async () => {
  const entry = { connection: "shop", sql: "SELECT 1", at: 5 };
  await history.add({ ...entry, by: "claude", error: null });
  await history.add({ ...entry, at: 9, by: "user", error: "stopped" });
  expect(await history.check("shop", "SELECT 1")).toEqual({
    hasRun: true,
    lastAt: 5,
  });
  expect(await history.check("other", "SELECT 1")).toEqual({
    hasRun: false,
    lastAt: 0,
  });
});

it("記録を読めないときに、前の記録を消さない", async () => {
  const log = path.join(directory, "history.jsonl");
  const entry = { connection: "shop", by: "user", error: null } as const;
  await history.add({ ...entry, sql: "x".repeat(600_000), at: 1 });
  // 書き足せるが、読めない
  chmodSync(log, 0o200);
  await history.add({ ...entry, sql: "y".repeat(600_000), at: 2 });
  await history.move("other", null);
  chmodSync(log, 0o600);
  expect(statSync(log).size).toBeGreaterThan(1_200_000);
});
