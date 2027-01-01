import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { DbError } from "../src/drivers/driver.js";
import { createSqlite } from "../src/drivers/sqlite.js";

let directory: string;
let file: string;
const PAGE = { offset: 0, limit: 100 };

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
  file = path.join(directory, "shop.db");
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT DEFAULT 'none');
    CREATE TABLE "order items" (
      customer INTEGER REFERENCES customers, line INTEGER, "a ""b""" BLOB,
      PRIMARY KEY (customer, line)
    ) WITHOUT ROWID;
    CREATE UNIQUE INDEX by_name ON customers (name);
    CREATE VIEW names AS SELECT name FROM customers;
    INSERT INTO customers VALUES (1, 'Ann', NULL), (2, 'Bob', ''), (3, '100%', 'x');
    INSERT INTO "order items" VALUES (1, 1, x'00ff10');
  `);
  db.close();
});

const hash = () =>
  createHash("sha256").update(readFileSync(file)).digest("hex");
const read = (sql: string) => createSqlite(file).read({ sql }, {}, PAGE);

describe("SQLite の読み取り", () => {
  it("値の種類を区別して返す", async () => {
    expect(
      await read(
        "SELECT NULL a, '' b, 9007199254740993 c, 1.5 d, x'00ff' e, printf('%.2000c', 'x') f",
      ),
    ).toMatchObject({
      columns: [..."abcdef"].map((name) => ({ name })),
      rows: [
        [
          null,
          "",
          "9007199254740993",
          1.5,
          { hex: "00ff", bytes: 2 },
          { length: 2000 },
        ],
      ],
      more: false,
    });
  });

  it("分けて読み、続きの有無を返す", async () => {
    const page = await createSqlite(file).read(
      { schema: null, table: "customers" },
      {},
      { offset: 1, limit: 1 },
    );
    expect(page).toMatchObject({ rows: [[2, "Bob", ""]], more: true });
  });

  it("並べ替えと絞り込みをデータベースに任せる", async () => {
    const driver = createSqlite(file);
    const sorted = await driver.read(
      { sql: "SELECT id, name FROM customers; -- 末尾" },
      { sort: { column: 0, descending: true } },
      PAGE,
    );
    expect(sorted.rows.map(([id]) => id)).toEqual([3, 2, 1]);
    const filtered = await driver.read(
      { schema: null, table: "customers" },
      { filters: [{ column: "name", text: "0%" }] },
      PAGE,
    );
    expect(filtered.rows).toEqual([[3, "100%", "x"]]);
  });

  it.each([
    "DELETE FROM customers",
    "DELETE FROM customers RETURNING id",
    "INSERT INTO customers VALUES (9, 'x', 'y') RETURNING *",
    "WITH a AS (SELECT 1) UPDATE customers SET name = id",
    "DROP TABLE customers",
    "SELECT 1; DELETE FROM customers",
    "SELECT 1; /* a */ DELETE FROM customers; -- b",
    "ATTACH DATABASE '$dir/new.db' AS other",
    "VACUUM INTO '$dir/new.db'",
    "VACUUM",
    "PRAGMA user_version = 5",
    "PRAGMA journal_mode = WAL",
    "BEGIN IMMEDIATE",
    "SELECT load_extension('x')",
    "",
    "-- だけ",
  ])("変える文と、読まない文を断る: %s", async (sql) => {
    const before = hash();
    const files = readdirSync(directory);
    const result = await read(sql.replace("$dir", directory)).catch(
      (error) => error,
    );
    // 設定を変える PRAGMA は、失敗せずに元の値を返すことがある
    if (!sql.startsWith("PRAGMA")) expect(result).toBeInstanceOf(DbError);
    expect(result.message).not.toBe("SQLite stopped unexpectedly.");
    expect(hash()).toBe(before);
    expect(readdirSync(directory)).toEqual(files);
  });

  it("ないファイルを作らない", async () => {
    const missing = path.join(directory, "missing.db");
    await expect(
      createSqlite(missing).read({ sql: "SELECT 1" }, {}, PAGE),
    ).rejects.toMatchObject({ code: "connect" });
    expect(existsSync(missing)).toBe(false);
  });

  it("エラーの文に、ファイルの場所を入れない", async () => {
    await expect(read("SELECT * FROM missing")).rejects.toThrow(
      /^no such table: missing$/,
    );
    await expect(
      createSqlite(directory).read({ sql: "SELECT 1" }, {}, PAGE),
    ).rejects.toThrow(/^Could not open the SQLite file\.$/);
  });
});

const ENDLESS =
  "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n";

describe("SQLite の中止", () => {
  it("終わらない文を止め、その間もほかの処理が動く", async () => {
    const abort = new AbortController();
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 10);
    setTimeout(() => abort.abort(), 500);
    await expect(
      createSqlite(file).read(
        { sql: ENDLESS },
        {},
        { ...PAGE, signal: abort.signal },
      ),
    ).rejects.toMatchObject({ code: "cancelled" });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(20);
  });

  it("時間の上限で止める", async () => {
    await expect(
      createSqlite(file).read({ sql: ENDLESS }, {}, { ...PAGE, timeout: 300 }),
    ).rejects.toMatchObject({ code: "timeout" });
  });

  it("書き込みの途中で止めても、何も変わらない", async () => {
    await expect(
      createSqlite(file).write(
        `INSERT INTO customers (name) ${ENDLESS.replace("count(*)", "'n' || i")}`,
        { timeout: 500 },
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect((await read("SELECT count(*) FROM customers")).rows).toEqual([[3]]);
  });
});

describe("SQLite の書き込み", () => {
  it("影響した行数を返す", async () => {
    const driver = createSqlite(file);
    expect(
      await driver.write("UPDATE customers SET note = 'n' WHERE id < 3"),
    ).toEqual({ affected: 2 });
    expect(await driver.write("CREATE TABLE t (a)")).toEqual({ affected: 0 });
  });

  it("失敗と複数の文では、何も変えない", async () => {
    const before = hash();
    const driver = createSqlite(file);
    await expect(
      driver.write("UPDATE customers SET name = 'same'"),
    ).rejects.toMatchObject({ code: "query" });
    await expect(
      driver.write("DELETE FROM customers; DELETE FROM customers"),
    ).rejects.toMatchObject({ code: "statements" });
    await expect(
      driver.write('DELETE FROM "order items" WHERE 1; COMMIT'),
    ).rejects.toMatchObject({ code: "statements" });
    expect(hash()).toBe(before);
  });
});

describe("SQLite の構造", () => {
  it("列、主キー、索引、外部キーを返す", async () => {
    const { tables } = await createSqlite(file).readSchema();
    expect(tables.map(({ name, kind }) => [name, kind])).toEqual([
      ["customers", "table"],
      ["names", "view"],
      ["order items", "table"],
    ]);
    expect(tables[0]).toMatchObject({
      schema: null,
      columns: [
        { name: "id", type: "INTEGER", nullable: false, primaryKey: 1 },
        { name: "name", nullable: false, primaryKey: 0, default: null },
        { name: "note", nullable: true, default: "'none'" },
      ],
      indexes: [{ name: "by_name", columns: ["name"], unique: true }],
    });
    expect(tables[2]).toMatchObject({
      columns: [{ primaryKey: 1 }, { primaryKey: 2 }, { name: 'a "b"' }],
      foreignKeys: [
        { columns: ["customer"], table: "customers", references: ["id"] },
      ],
    });
  });
});

describe("ほかのプロセスが使っている SQLite", () => {
  it.each(["WAL", "DELETE"])(
    "書き込み中でも、確定した値を読む: %s",
    async (mode) => {
      const db = new DatabaseSync(file);
      try {
        db.exec(`PRAGMA journal_mode = ${mode}; BEGIN IMMEDIATE;`);
        db.exec("UPDATE customers SET name = 'draft' WHERE id = 1");
        const { rows } = await read("SELECT name FROM customers WHERE id = 1");
        expect(rows).toEqual([["Ann"]]);
        db.exec("COMMIT");
        const after = await read("SELECT name FROM customers WHERE id = 1");
        expect(after.rows).toEqual([["draft"]]);
      } finally {
        db.close();
      }
    },
  );
});
