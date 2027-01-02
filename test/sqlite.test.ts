import { fork, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DbError } from "../src/drivers/driver.js";
import { createSqlite } from "../src/drivers/sqlite.js";
import type { Job } from "../src/drivers/sqlite-process.js";

let directory: string;
let file: string;
const PAGE = { offset: 0, limit: 100 };
const PROGRAM = new URL("../src/drivers/sqlite-process.ts", import.meta.url);
const WAIT = { timeout: 10_000, interval: 50 };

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
      { filters: [{ column: 1, text: "0%" }], columns: ["id", "name"] },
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

describe("読みにくい構造の SQLite", () => {
  const change = (sql: string) => {
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
  };

  it("壊れたビューがあっても、ほかのテーブルを返す", async () => {
    change(
      "CREATE TABLE gone (x); CREATE VIEW broken AS SELECT x FROM gone; DROP TABLE gone;",
    );
    const { tables } = await createSqlite(file).readSchema();
    expect(tables).toHaveLength(4);
    expect(tables.find(({ name }) => name === "broken")?.columns).toEqual([]);
  });

  it("外部キーの大文字と小文字の違いを、参照先の名前にそろえる", async () => {
    change("CREATE TABLE refs (c INTEGER REFERENCES CUSTOMERS(ID))");
    const { tables } = await createSqlite(file).readSchema();
    expect(
      tables.find(({ name }) => name === "refs")?.foreignKeys,
    ).toMatchObject([{ table: "customers", references: ["id"] }]);
  });
});

it("SQLite: 同じ名前の列があっても、選んだ列で絞り込む", async () => {
  expect(
    await createSqlite(file).read(
      { sql: "SELECT 1 AS id, 7 AS id UNION ALL SELECT 7, 1;" },
      {
        filters: [{ column: 1, text: "7" }],
        columns: ["id", "id"],
        sort: { column: 0, descending: true },
      },
      PAGE,
    ),
  ).toMatchObject({
    columns: [{ name: "id" }, { name: "id" }],
    rows: [[1, 7]],
  });
});

it("SQLite: source という名前のテーブルも、並べ替えと絞り込みができる", async () => {
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE source (id); INSERT INTO source VALUES (1), (2)");
  db.close();
  const long = `id /* ${"x".repeat(1200)} */ + 0`;
  expect(
    await createSqlite(file).read(
      { sql: `SELECT id, id, ${long} FROM source` },
      { columns: ["id", "id", long], sort: { column: 1, descending: true } },
      PAGE,
    ),
  ).toMatchObject({
    columns: [{ name: "id" }, { name: "id" }, { name: long }],
    rows: [
      [2, 2, 2],
      [1, 1, 1],
    ],
  });
});

it("SQLite: 親が許すまで、書き込みを確定しない", async () => {
  const names = async () =>
    (await read("SELECT name FROM customers ORDER BY id")).rows.flat();
  const start = async () => {
    const child = fork(fileURLToPath(PROGRAM));
    const job: Job = {
      file,
      task: { kind: "write", sql: "UPDATE customers SET name = name || '!'" },
    };
    child.send(job);
    expect((await once(child, "message"))[0]).toEqual({ isReady: true });
    return child;
  };
  const stopped = await start();
  stopped.kill("SIGKILL");
  await once(stopped, "exit");
  expect(await names()).toEqual(["Ann", "Bob", "100%"]);
  const child = await start();
  expect(await names()).toEqual(["Ann", "Bob", "100%"]);
  child.send("commit");
  expect((await once(child, "message"))[0]).toEqual({ value: { affected: 3 } });
  expect(await names()).toEqual(["Ann!", "Bob!", "100%!"]);
});

describe("SQLite のファイルの場所", () => {
  it("同じ文字を含む名前や値は、使える", async () => {
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TABLE database_list (x); INSERT INTO database_list VALUES ('database_list')",
    );
    db.close();
    expect((await read("SELECT x FROM database_list")).rows).toEqual([
      ["database_list"],
    ]);
  });

  it.each([
    "PRAGMA database_list",
    "EXPLAIN PRAGMA database_list",
    "explain /* a */ query plan PRAGMA database_list",
    '/* a */ PRAGMA/**/main."database_list"',
    "SELECT '--', file FROM \"pragma_database_list\"",
    "SELECT hex(file) FROM pragma_Database_List",
  ])("読めない: %s", async (sql) => {
    await expect(read(sql)).rejects.toSatisfy(
      (error: DbError) =>
        error.code === "query" && !error.message.includes(directory),
    );
  });
});

describe("親のプロセスが終わった SQLite", () => {
  it.each(["SIGTERM", "SIGKILL"] as const)(
    "子プロセスも終わり、書き込みを取り消す: %s",
    async (signal) => {
      // 途中の値をファイルに書き出したあとも、終わらない
      const sql = `INSERT INTO customers (name)
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n)
        SELECT hex(randomblob(500)) FROM n WHERE i < 20000`;
      const job: Job = { file, task: { kind: "write", sql } };
      const parent = spawn(process.execPath, [
        "-e",
        `require("node:child_process").fork(${JSON.stringify(fileURLToPath(PROGRAM))}).send(${JSON.stringify(job)})`,
      ]);
      await vi.waitFor(
        () => expect(statSync(file).size).toBeGreaterThan(1_000_000),
        WAIT,
      );
      parent.kill(signal);
      // 子が残っている間は、ロックが外れない
      await vi.waitFor(
        async () =>
          expect((await read("SELECT count(*) FROM customers")).rows).toEqual([
            [3],
          ]),
        WAIT,
      );
    },
  );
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

it("SQLite: テーブルを消しても、参照している行を消さない", async () => {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (parent REFERENCES parent ON DELETE CASCADE);
    INSERT INTO parent VALUES (1), (2);
    INSERT INTO child VALUES (1), (2);
  `);
  db.close();
  const driver = createSqlite(file);
  for (const sql of [
    "CREATE TABLE parent_new (id INTEGER PRIMARY KEY, x)",
    "INSERT INTO parent_new SELECT id, 0 FROM parent",
    "/* a */ -- b\n DROP TABLE parent",
    "ALTER TABLE parent_new RENAME TO parent",
  ])
    await driver.write(sql);
  expect((await read("SELECT parent FROM child")).rows).toEqual([[1], [2]]);
  // 行を消すときは、外部キーの指定に従う
  await driver.write("DELETE FROM parent WHERE id = 1");
  expect((await read("SELECT parent FROM child")).rows).toEqual([[2]]);
});

it.each(["?", "?1", ":name", "@name", "$name"])(
  "SQLite: 値のない引数がある文を断る: %s",
  async (parameter) => {
    const driver = createSqlite(file);
    for (const run of [
      () => driver.write(`UPDATE customers SET note = ${parameter}`),
      () => read(`SELECT ${parameter}`),
    ])
      await expect(run()).rejects.toMatchObject({
        code: "query",
        message: expect.stringContaining("parameter"),
      });
    // 文字列の中の同じ文字は、引数ではない
    await driver.write(`UPDATE customers SET note = '${parameter}'`);
    expect((await read("SELECT DISTINCT note FROM customers")).rows).toEqual([
      [parameter],
    ]);
  },
);

it("SQLite: 大きすぎる結果は、集めるのをやめる", async () => {
  await expect(
    createSqlite(file).read(
      {
        sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) SELECT hex(zeroblob(2500000)) FROM n",
      },
      {},
      { ...PAGE, maxLength: Number.MAX_SAFE_INTEGER },
    ),
  ).rejects.toMatchObject({ code: "too-large" });
});

it("SQLite: 大きな整数を返す書き込みも、確定する", async () => {
  const driver = createSqlite(file);
  expect(
    await driver.write(
      "INSERT INTO customers VALUES (1234567890123456789, 'c', NULL) RETURNING id",
    ),
  ).toEqual({ affected: 1 });
  expect((await read("SELECT max(id) FROM customers")).rows).toEqual([
    ["1234567890123456789"],
  ]);
});

it("SQLite: 文が変えた行と、連動して変わった行を分けて数える", async () => {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (parent REFERENCES parent ON DELETE CASCADE);
    INSERT INTO parent VALUES (1), (2);
    INSERT INTO child VALUES (1), (1), (1);
  `);
  db.close();
  const driver = createSqlite(file);
  expect(await driver.write("DELETE FROM parent WHERE id = 1")).toEqual({
    affected: 1,
    related: 3,
  });
  expect(await driver.write("DELETE FROM parent WHERE id = 2")).toEqual({
    affected: 1,
  });
});

describe("SQLite で、次の文に残らない書き込み", () => {
  it.each([
    "PRAGMA foreign_keys = OFF",
    "/* a */ PRAGMA /* b */ main . journal_mode = MEMORY",
    "pragma defer_foreign_keys(1)",
    "BEGIN",
    "SAVEPOINT a",
    "COMMIT",
    "ROLLBACK",
    "ATTACH DATABASE ':memory:' AS other",
  ])("成功と伝えずに断る: %s", async (sql) => {
    const before = hash();
    await expect(createSqlite(file).write(sql)).rejects.toMatchObject({
      code: "query",
      message: expect.stringContaining("no effect"),
    });
    expect(hash()).toBe(before);
  });

  it("ファイルに残る PRAGMA は、実行する", async () => {
    await createSqlite(file).write("PRAGMA main.user_version = 7");
    expect((await read("PRAGMA user_version")).rows).toEqual([[7]]);
  });
});

it("SQLite: 並べ替えられない結果に、印を付ける", async () => {
  for (const sql of [
    "PRAGMA table_info(customers)",
    "-- a\nEXPLAIN QUERY PLAN SELECT * FROM customers",
  ])
    expect(await read(sql)).toMatchObject({ isFixed: true });
  expect(await read("SELECT 1")).not.toHaveProperty("isFixed");
});

it("SQLite: ビューとトリガーを通しても、ファイルの場所を読めない", async () => {
  const run = (sql: string) => {
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
  };
  run("CREATE VIEW leak AS SELECT substr(file, 2) FROM pragma_database_list");
  const driver = createSqlite(file);
  await expect(read("SELECT * FROM leak")).rejects.toMatchObject({
    code: "query",
    message: expect.stringContaining("pragma_database_list"),
  });
  await driver.write("DROP VIEW leak");
  expect((await read("SELECT count(*) FROM customers")).rows).toEqual([[3]]);
  run(`CREATE TRIGGER leak AFTER UPDATE ON customers BEGIN
    INSERT INTO customers (name) SELECT file FROM pragma_database_list; END`);
  await expect(
    driver.write("UPDATE customers SET note = 'a' WHERE id = 1"),
  ).rejects.toMatchObject({ code: "query" });
});
