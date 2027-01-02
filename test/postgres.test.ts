import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DbError } from "../src/drivers/driver.js";
import { createPostgres } from "../src/drivers/postgres.js";
import { startPostgres, type TestServer } from "./postgres-server.js";

let server: TestServer;
const PAGE = { offset: 0, limit: 100 };
const driver = () => createPostgres(server.admin);
const read = (sql: string) => driver().read({ sql }, {}, PAGE);

beforeAll(async () => {
  server = await startPostgres();
}, 60_000);
afterAll(() => server?.stop());

beforeEach(async () => {
  await server.run(`
    DROP SCHEMA IF EXISTS shop CASCADE;
    DROP SCHEMA public CASCADE;
    CREATE SCHEMA public;
    CREATE SCHEMA shop;
    CREATE TABLE customers (id int PRIMARY KEY, name text NOT NULL, note text DEFAULT 'none');
    CREATE UNIQUE INDEX by_name ON customers (name);
    INSERT INTO customers VALUES (1, 'Ann', NULL), (2, 'Bob', ''), (3, '100%', 'x');
    CREATE TABLE shop."order items" (
      customer int REFERENCES public.customers, line int, "a ""b""" bytea,
      PRIMARY KEY (customer, line)
    );
    CREATE VIEW names AS SELECT name FROM customers;
    CREATE SEQUENCE counter;
    CREATE FUNCTION wipe() RETURNS int LANGUAGE plpgsql AS
      $$ BEGIN DELETE FROM customers; RETURN 1; END $$;
    CREATE FUNCTION escape() RETURNS int LANGUAGE plpgsql AS
      $$ BEGIN SET TRANSACTION READ WRITE; DELETE FROM customers; RETURN 1; END $$;
  `);
});

const snapshot = () =>
  server.run(`
    SELECT (SELECT json_agg(c ORDER BY id) FROM customers c) AS rows,
      (SELECT last_value::text || is_called FROM counter) AS counter,
      (SELECT count(*) FROM pg_class) AS relations,
      (SELECT json_agg(setting ORDER BY name) FROM pg_db_role_setting, pg_settings
        WHERE name = 'default_transaction_read_only') AS settings`);

describe("PostgreSQL の読み取り", () => {
  it("PostgreSQL が示す形のまま返す", async () => {
    expect(
      await read(
        "SELECT NULL::text a, '' b, 9007199254740993 c, 1.50 d, '\\x00ff'::bytea e, repeat('x', 2000) f, true g, DATE '2026-01-02' h, ARRAY[1,2] i",
      ),
    ).toEqual({
      columns: [
        { name: "a", type: "text" },
        { name: "b", type: "text" },
        { name: "c", type: "bigint" },
        { name: "d", type: "numeric" },
        { name: "e", type: "bytea" },
        { name: "f", type: "text" },
        { name: "g", type: "boolean" },
        { name: "h", type: "date" },
        { name: "i", type: "integer[]" },
      ],
      rows: [
        [
          null,
          "",
          "9007199254740993",
          "1.50",
          { hex: "00ff", bytes: 2 },
          { text: "x".repeat(1000), length: 2000 },
          true,
          "2026-01-02",
          "{1,2}",
        ],
      ],
      more: false,
    });
  });

  it("行がなくても列を返す", async () => {
    expect(await read("SELECT id FROM customers WHERE false")).toEqual({
      columns: [{ name: "id", type: "integer" }],
      rows: [],
      more: false,
    });
  });

  it("分けて読み、並べ替えと絞り込みをデータベースに任せる", async () => {
    const source = { schema: "public", table: "customers" };
    expect(
      await driver().read(source, {}, { offset: 1, limit: 1 }),
    ).toMatchObject({ rows: [["2", "Bob", ""]], more: true });
    const sorted = await driver().read(
      { sql: "SELECT id, name FROM customers; -- 末尾" },
      { sort: { column: 0, descending: true } },
      PAGE,
    );
    expect(sorted.rows.map(([id]) => id)).toEqual(["3", "2", "1"]);
    const filtered = await driver().read(
      source,
      { filters: [{ column: 1, text: "0%" }], columns: ["id", "name"] },
      PAGE,
    );
    expect(filtered.rows).toEqual([["3", "100%", "x"]]);
  });

  it("E で始まる文字列と入れ子のコメントがあっても、並べ替える", async () => {
    const result = await driver().read(
      { sql: "SELECT E'it\\'s -- x' AS a /* b /* ; */ c */; -- d" },
      { sort: { column: 0, descending: false } },
      PAGE,
    );
    expect(result.rows).toEqual([["it's -- x"]]);
  });

  it("大きすぎる結果は、集めるのをやめる", async () => {
    await expect(
      driver().read(
        {
          sql: "SELECT repeat('x', 5000000) FROM generate_series(1, 100)",
        },
        {},
        { ...PAGE, maxLength: Number.MAX_SAFE_INTEGER },
      ),
    ).rejects.toMatchObject({ code: "too-large" });
  });

  it.each([
    "/* a /* b */ c */ EXPLAIN SELECT * FROM customers",
    "EXPLAIN SELECT * FROM customers",
    "SHOW server_version",
    "VALUES (1)",
    "WITH a AS (SELECT 1) SELECT * FROM a",
    "-- 説明\nTABLE customers",
  ])("読む文を通す: %s", async (sql) => {
    expect((await read(sql)).rows.length).toBeGreaterThan(0);
  });

  it.each([
    "DELETE FROM customers",
    "DELETE FROM customers RETURNING id",
    "WITH gone AS (DELETE FROM customers RETURNING *) SELECT * FROM gone",
    "EXPLAIN ANALYZE DELETE FROM customers",
    "SELECT 1; DELETE FROM customers",
    "COMMIT",
    "COMMIT; DELETE FROM customers",
    "ROLLBACK; DELETE FROM customers",
    "SET TRANSACTION READ WRITE",
    "SET TRANSACTION READ WRITE; DELETE FROM customers",
    "SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE",
    "SELECT set_config('transaction_read_only', 'off', false), wipe()",
    "SELECT wipe()",
    "SELECT escape()",
    "EXPLAIN ANALYZE SELECT escape()",
    "DO $$ BEGIN SET TRANSACTION READ WRITE; DELETE FROM customers; END $$",
    "DO $$ BEGIN COMMIT; DELETE FROM customers; END $$",
    "CALL wipe()",
    "SELECT nextval('counter')",
    "SELECT * INTO copied FROM customers",
    "CREATE TABLE copied AS SELECT * FROM customers",
    "SELECT * FROM customers FOR UPDATE",
    "COPY customers TO '$dir/out'",
    "COPY customers TO PROGRAM 'touch $dir/out'",
    "COPY (SELECT 1) TO STDOUT",
    "/* a /* b */ explain */ COPY (SELECT 1) TO PROGRAM 'touch $dir/out'",
    "--a\rCOPY (SELECT 1) TO PROGRAM 'touch $dir/out' /*\nexplain */",
    "PREPARE p AS DELETE FROM customers",
    "TRUNCATE customers",
    "NOTIFY a",
    "VACUUM",
    "",
  ])("変える文を断る: %s", async (sql) => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
    const before = await snapshot();
    await expect(read(sql.replace("$dir", directory))).rejects.toBeInstanceOf(
      DbError,
    );
    expect(await snapshot()).toEqual(before);
    expect(existsSync(path.join(directory, "out"))).toBe(false);
  });

  it("並べ替えと絞り込みを付けても、包みを閉じて変えられない", async () => {
    const before = await snapshot();
    for (const sql of [
      "SELECT 1) a; DELETE FROM customers; --",
      "DELETE FROM customers RETURNING id",
    ])
      await expect(
        driver().read(
          { sql },
          { sort: { column: 0, descending: false } },
          PAGE,
        ),
      ).rejects.toBeInstanceOf(DbError);
    expect(await snapshot()).toEqual(before);
  });
});

const waiting = () =>
  server.run(
    "SELECT pid FROM pg_stat_activity WHERE state = 'active' AND application_name = 'tako-db' AND wait_event = 'PgSleep'",
  );

describe("PostgreSQL の中止", () => {
  it("サーバーの側のクエリも止める", async () => {
    const abort = new AbortController();
    const running = driver().read(
      { sql: "SELECT pg_sleep(60)" },
      {},
      { ...PAGE, signal: abort.signal },
    );
    running.catch(() => {});
    await expect.poll(waiting).toHaveLength(1);
    abort.abort();
    await expect(running).rejects.toMatchObject({ code: "cancelled" });
    await expect.poll(waiting).toHaveLength(0);
  });

  it("時間の上限で止める。SQL から上限を外せない", async () => {
    for (const sql of [
      "SELECT pg_sleep(60)",
      "SELECT set_config('statement_timeout', '0', false), pg_sleep(60)",
    ])
      await expect(
        driver().read({ sql }, {}, { ...PAGE, timeout: 300 }),
      ).rejects.toMatchObject({ code: "timeout" });
    await expect.poll(waiting).toHaveLength(0);
  });

  it("書き込みの途中で止めても、何も変わらない", async () => {
    const before = await snapshot();
    await expect(
      driver().write(
        "WITH gone AS (DELETE FROM customers RETURNING id) SELECT pg_sleep(60) FROM gone",
        { timeout: 300 },
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(await snapshot()).toEqual(before);
  });
});

describe("PostgreSQL の書き込み", () => {
  it("影響した行数を返す", async () => {
    expect(
      await driver().write("UPDATE customers SET note = 'n' WHERE id < 3"),
    ).toEqual({ affected: 2 });
    for (const sql of [
      "CREATE TABLE t (a int)",
      "DO $$ BEGIN UPDATE customers SET note = 'd'; END $$",
      "TRUNCATE customers CASCADE",
    ])
      expect(await driver().write(sql)).toEqual({ affected: null });
    expect(await server.run("SELECT count(*)::int n FROM t")).toEqual([
      { n: 0 },
    ]);
  });

  it("失敗と複数の文では、何も変えない", async () => {
    const before = await snapshot();
    for (const sql of [
      "UPDATE customers SET name = 'same'",
      'DELETE FROM shop."order items"; DELETE FROM customers',
    ])
      await expect(driver().write(sql)).rejects.toBeInstanceOf(DbError);
    expect(await snapshot()).toEqual(before);
  });
});

describe("PostgreSQL の構造", () => {
  it("スキーマ、列、主キー、索引、外部キーを返す", async () => {
    const { tables } = await driver().readSchema();
    expect(
      tables.map((table) => [table.schema, table.name, table.kind]),
    ).toEqual([
      ["public", "customers", "table"],
      ["public", "names", "view"],
      ["shop", "order items", "table"],
    ]);
    expect(tables[0]).toMatchObject({
      columns: [
        { name: "id", type: "integer", nullable: false, primaryKey: 1 },
        { name: "name", nullable: false, primaryKey: 0, default: null },
        { name: "note", nullable: true, default: "'none'::text" },
      ],
      indexes: [{ name: "by_name", columns: ["name"], unique: true }],
      foreignKeys: [],
    });
    expect(tables[2]).toMatchObject({
      columns: [{ primaryKey: 1 }, { primaryKey: 2 }, { name: 'a "b"' }],
      foreignKeys: [
        {
          columns: ["customer"],
          schema: "public",
          table: "customers",
          references: ["id"],
        },
      ],
    });
  });
});

it("PostgreSQL: 確定の途中で切れたら、変わったかわからないと伝える", async () => {
  await server.run(`
    CREATE SCHEMA late;
    CREATE TABLE late.t (x int);
    CREATE FUNCTION late.wait() RETURNS trigger LANGUAGE plpgsql
      AS $$ BEGIN PERFORM pg_sleep(20); RETURN NULL; END $$;
    CREATE CONSTRAINT TRIGGER slow AFTER INSERT ON late.t
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION late.wait();
  `);
  try {
    const writing = driver()
      .write("INSERT INTO late.t VALUES (1)")
      .catch((error: DbError) => error);
    await vi.waitFor(
      async () =>
        expect(
          await server.run(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'COMMIT' AND state = 'active'",
          ),
        ).toHaveLength(1),
      { timeout: 10_000 },
    );
    expect(await writing).toMatchObject({
      message: expect.stringContaining("may or may not"),
    });
  } finally {
    await server.run("DROP SCHEMA late CASCADE");
  }
});

it("PostgreSQL: 同じ名前の列があっても、選んだ列で絞り込む", async () => {
  expect(
    await driver().read(
      { sql: "SELECT 1 AS id, 7 AS id UNION ALL SELECT 7, 1;" },
      { filters: [{ column: 1, text: "7" }], columns: ["id", "id"] },
      PAGE,
    ),
  ).toMatchObject({
    columns: [{ name: "id" }, { name: "id" }],
    rows: [["1", "7"]],
  });
});

describe("PostgreSQL の分割と INCLUDE", () => {
  const read = async (name: string) =>
    (await driver().readSchema()).tables.find((table) => table.name === name);

  it("分割したテーブルへの外部キーを、1 つだけ返す", async () => {
    await server.run(`
      CREATE SCHEMA parts;
      CREATE TABLE parts.whole (id int PRIMARY KEY) PARTITION BY RANGE (id);
      CREATE TABLE parts.one PARTITION OF parts.whole FOR VALUES FROM (0) TO (9);
      CREATE TABLE parts.two PARTITION OF parts.whole FOR VALUES FROM (9) TO (19);
      CREATE TABLE parts.child (id int REFERENCES parts.whole) PARTITION BY RANGE (id);
      CREATE TABLE parts.child_one PARTITION OF parts.child FOR VALUES FROM (0) TO (9);
    `);
    try {
      for (const name of ["child", "child_one"])
        expect((await read(name))?.foreignKeys).toMatchObject([
          { table: "whole", references: ["id"] },
        ]);
    } finally {
      await server.run("DROP SCHEMA parts CASCADE");
    }
  });

  it("INCLUDE の列を、主キーに数えない", async () => {
    await server.run(
      "CREATE SCHEMA inc; CREATE TABLE inc.inc (b int, a int, PRIMARY KEY (a) INCLUDE (b))",
    );
    try {
      expect((await read("inc"))?.columns).toMatchObject([
        { name: "b", primaryKey: 0 },
        { name: "a", primaryKey: 1 },
      ]);
    } finally {
      await server.run("DROP SCHEMA inc CASCADE");
    }
  });
});

describe("PostgreSQL のエラー", () => {
  it("接続先の情報を、エラーの文に入れない", async () => {
    const { admin } = server;
    const secret = `${admin.password}x`;
    const cases = [
      { ...admin, password: secret },
      { ...admin, user: "nobody_here" },
      { ...admin, database: "missing_db" },
      { ...admin, host: "missing-host.example" },
      { ...admin, port: 1 },
      { ...admin, ssl: "require" as const },
    ];
    for (const connection of cases) {
      const error: DbError = await createPostgres(connection)
        .read({ sql: "SELECT 1" }, {}, PAGE)
        .then(
          () => expect.unreachable(),
          (reason) => reason,
        );
      expect(error).toMatchObject({ code: "connect" });
      for (const word of [
        connection.password,
        connection.user,
        connection.database,
        connection.host,
        String(connection.port),
      ])
        expect(error.message).not.toContain(word);
    }
  });

  it("クエリのエラーから、ユーザーの名前を消す", async () => {
    for (const sql of [
      "SELECT current_user::int",
      "SELECT 'my_admin_user_2', current_user::int",
    ])
      await expect(read(sql)).rejects.toSatisfy(
        (error: DbError) =>
          error.code === "query" &&
          error.message.includes("integer") &&
          !error.message.includes("admin_user"),
      );
  });

  it("SQL に書いた名前は隠さず、パスワードを言い当てたかも教えない", async () => {
    const { user, password } = server.admin;
    for (const name of [user, password, "other"])
      await expect(read(`SELECT * FROM "${name}"`)).rejects.toThrow(
        `relation "${name}" does not exist`,
      );
  });
});

it.each([
  "BEGIN",
  "START TRANSACTION",
  "COMMIT",
  "ROLLBACK",
  "SAVEPOINT a",
  "SET search_path = shop",
  "SET LOCAL session_replication_role = replica",
  "RESET ALL",
  "PREPARE p AS DELETE FROM customers",
  "LOCK TABLE customers",
])(
  "PostgreSQL: 次の文に残らない書き込みを、成功と伝えない: %s",
  async (sql) => {
    await expect(driver().write(sql)).rejects.toMatchObject({
      code: "query",
      message: expect.stringContaining("no effect"),
    });
  },
);

it("PostgreSQL: 並べ替えられない結果に、印を付ける", async () => {
  for (const sql of ["SHOW server_version", "EXPLAIN SELECT 1"])
    expect(await read(sql)).toMatchObject({ isFixed: true });
  expect(await read("SELECT 1")).not.toHaveProperty("isFixed");
});
