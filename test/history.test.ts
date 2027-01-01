import { mkdtempSync } from "node:fs";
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
  const directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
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
  expect((await api.exportCsv(ticket, signal)).length).toBeGreaterThan(
    1_500_000,
  );
});
