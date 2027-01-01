import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Connections } from "../src/connections.js";
import { History } from "../src/history.js";
import { createMcpServer } from "../src/mcp.js";
import { describeTables } from "../src/mcp-parts.js";
import { readBrief } from "../src/web/result/brief.js";

let directory: string;
let file: string;
let client: Client;

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
  file = path.join(directory, "shop.db");
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO customers VALUES (1, 'Ann'), (2, 'Bob')",
  );
  db.close();
  const connections = new Connections(directory);
  await connections.save(
    { kind: "sqlite", name: "shop", writable: true, file },
    null,
  );
  await connections.save(
    { kind: "sqlite", name: "locked", writable: false, file },
    null,
  );
  await connections.save(
    {
      kind: "postgresql",
      name: "remote",
      writable: false,
      host: "private-host.example",
      port: 54321,
      database: "private_db",
      user: "private_user",
      password: "private-word",
      ssl: "disable",
    },
    null,
  );
  const [near, far] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "test", version: "1.0.0" });
  await createMcpServer(directory).connect(far);
  await client.connect(near);
});
afterEach(() => client.close());

async function call(name: string, args: Record<string, unknown> = {}) {
  const { content, isError } = await client.callTool({
    name,
    arguments: args,
  });
  const [item] = content as { text: string }[];
  const text = item?.text ?? "";
  return isError ? { error: text } : JSON.parse(text);
}

describe("ツール", () => {
  it("書き込みのツールだけが、呼ぶたびに利用者の確認を求める", async () => {
    const { tools } = await client.listTools();
    const asking = tools.filter(
      ({ _meta }) => _meta?.["anthropic/requiresUserInteraction"] === true,
    );
    expect(asking.map(({ name }) => name)).toEqual(["write"]);
    // 結果の表からは呼べない
    expect(asking[0]?._meta?.ui).toEqual({ visibility: ["model"] });
    expect(
      tools
        .filter(({ annotations }) => !annotations?.readOnlyHint)
        .map(({ name }) => name),
    ).toEqual(["write"]);
  });

  it("接続の名前だけを見せ、接続先を出さない", async () => {
    const list = await call("list_connections");
    expect(list.connections).toEqual([
      { name: "shop", kind: "sqlite", writable: true },
      { name: "locked", kind: "sqlite", writable: false },
      { name: "remote", kind: "postgresql", writable: false },
    ]);
    const failed = await call("query", {
      connection: "remote",
      sql: "SELECT 1",
    });
    expect(failed.error).toContain("Could not connect.");
    const text = JSON.stringify([list, failed]);
    for (const word of ["private", "54321", directory])
      expect(text).not.toContain(word);
  });

  it("構造を、一覧と 1 つのテーブルで返す", async () => {
    expect(await call("get_schema", { connection: "shop" })).toEqual({
      tables: [
        {
          schema: null,
          name: "customers",
          kind: "table",
          columns: ["id", "name"],
        },
      ],
      total: 1,
    });
    const one = await call("get_schema", {
      connection: "shop",
      table: "customers",
    });
    expect(one.tables[0].columns[0]).toMatchObject({ type: "INTEGER" });
    expect(
      (await call("get_schema", { connection: "shop", table: "x" })).error,
    ).toContain("No table");
  });

  it("テーブルが多くても、受け取れる長さに収める", () => {
    const column = { type: "", nullable: true, primaryKey: 0, default: null };
    const tables = Array.from({ length: 200 }, (_, index) => ({
      schema: null,
      name: `table ${index}`,
      kind: "table" as const,
      columns: Array.from({ length: 30 }, (_, at) => ({
        ...column,
        name: `a long column name ${at}`,
      })),
      indexes: [],
      foreignKeys: [],
    }));
    const text = JSON.stringify(describeTables({ tables }, {}));
    expect(text.length).toBeLessThan(34_000);
    expect(JSON.parse(text).total).toBe(200);
  });

  it("結果の件数と、先頭の一部だけを返す", async () => {
    const many =
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000) SELECT i, printf('%.900c', 'x') FROM n";
    const result = await call("query", { connection: "shop", sql: many });
    expect(result.rowCount).toBe("more than 1000");
    expect(result.rows).toHaveLength(50);
    expect(result.rows[0][1]).toEqual({ text: "x".repeat(200), length: 900 });
    // tako は、2 万文字を超えた分を切って表に渡す
    const wide = await call("query", {
      connection: "shop",
      sql: many.replace("i, ", "i, printf('%.900c', 'y'), "),
    });
    expect(JSON.stringify(wide).length).toBeLessThan(20_000);
    expect(readBrief(JSON.stringify(wide))).toMatchObject({
      columns: wide.columns,
      rows: wide.rows,
      more: true,
    });
    const view = await call("read_rows", {
      connection: "shop",
      sql: many,
      offset: 4900,
    });
    expect(view.rows).toHaveLength(100);
    expect(view.more).toBe(false);
  });

  it("同じ名前の列があっても、並べ替えた結果の列の名前を変えない", async () => {
    const view = await call("read_rows", {
      connection: "shop",
      sql: "SELECT id, id FROM customers",
      offset: 0,
      sort: { column: 1, descending: true },
      columns: ["id", "id"],
    });
    expect(view).toMatchObject({
      columns: [{ name: "id" }, { name: "id" }],
      rows: [
        [2, 2],
        [1, 1],
      ],
    });
  });

  it("読み取りのツールでは変えられず、書き込みは許した接続だけで動く", async () => {
    const sql = "DELETE FROM customers WHERE id = 1";
    const count = async () =>
      (
        await call("query", {
          connection: "shop",
          sql: "SELECT count(*) FROM customers",
        })
      ).rows;
    for (const [name, args] of [
      ["query", { connection: "shop", sql }],
      ["read_rows", { connection: "shop", sql, offset: 0 }],
      ["write", { connection: "locked", sql }],
    ] as const)
      expect((await call(name, args)).error).toBeTruthy();
    expect(await count()).toEqual([[2]]);
    expect(await call("write", { connection: "shop", sql })).toEqual({
      affected: 1,
    });
    expect(await count()).toEqual([[1]]);
  });

  it("実行した SQL を履歴に残す", async () => {
    await call("query", { connection: "shop", sql: "SELECT 1" });
    await call("query", { connection: "shop", sql: "SELECT x" });
    expect(await new History(directory).list("shop")).toMatchObject([
      { sql: "SELECT x", by: "claude", error: "no such column: x" },
      { sql: "SELECT 1", by: "claude", error: null },
    ]);
  });
});

it("Claude に返した文を、表の行にする", () => {
  const columns = [{ name: "a", type: "" }];
  const text = (rowCount: number | string) =>
    JSON.stringify({ columns, rows: [[1]], rowCount });
  expect(readBrief(text(1))).toEqual({ columns, rows: [[1]], more: false });
  expect(readBrief(text(2)).more).toBe(true);
  expect(readBrief(text("more than 1000")).more).toBe(true);
  expect(readBrief(text(1).slice(0, 20))).toEqual({
    columns: [],
    rows: [],
    more: true,
  });
});
