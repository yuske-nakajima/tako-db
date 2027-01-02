import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Driver } from "../src/drivers/driver.js";
import { createPostgres } from "../src/drivers/postgres.js";
import { type RelayOptions, startRelay } from "./postgres-relay.js";
import { startPostgres, type TestServer } from "./postgres-server.js";

let server: TestServer;
const PAGE = { offset: 0, limit: 100 };

beforeAll(async () => {
  server = await startPostgres();
  await server.run("CREATE TABLE notes (id int)");
}, 60_000);
afterAll(() => server?.stop());

async function through(
  options: RelayOptions,
  action: (driver: Driver, events: string[]) => Promise<void>,
): Promise<void> {
  const relay = await startRelay(server.admin.port, options);
  try {
    await action(
      createPostgres({ ...server.admin, port: relay.port }),
      relay.events,
    );
  } finally {
    relay.stop();
  }
}

it("時間の上限と接続の番号を、トランザクションの中だけで扱う", async () => {
  await through({}, async (driver, events) => {
    await driver.read({ sql: "SELECT 1" }, {}, PAGE);
    await driver.write("INSERT INTO notes VALUES (1)");
    for (const id of [1, 2]) {
      const sent = events.filter((event) => event.startsWith(`${id}:`));
      expect(sent[0]).toMatch(/: BEGIN/);
      expect(sent[1]).toMatch(/'statement_timeout', \$1, true\)/);
    }
  });
});

it("止める要求が届くまで、接続を手放さない", async () => {
  await through({ secondDelay: 800 }, async (driver, events) => {
    await expect(
      driver.read(
        { sql: "SELECT pg_sleep(0.6)" },
        {},
        { ...PAGE, timeout: 300 },
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    await vi.waitFor(() => {
      expect(events).toContain("1: 切断");
      expect(events.join()).toContain("pg_cancel_backend");
    });
    expect(
      events.findIndex((event) => event.includes("pg_cancel_backend")),
    ).toBeLessThan(events.indexOf("1: 切断"));
  });
});

it("確定の返事が届かないままなら、変わったかわからないと伝える", async () => {
  await through({ silentAfter: "COMMIT" }, async (driver) => {
    await expect(
      driver.write("INSERT INTO notes VALUES (2)", { timeout: 500 }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("may or may not"),
    });
  });
}, 15_000);

it("確定の途中で中継が切ったときも、変わったかわからないと伝える", async () => {
  const fields = Buffer.from(
    "SFATAL\0VFATAL\0C08P01\0Mserver conn crashed?\0\0",
  );
  const head = Buffer.from("E\0\0\0\0");
  head.writeInt32BE(fields.length + 4, 1);
  const lastWords = Buffer.concat([head, fields]);
  await through({ silentAfter: "COMMIT", lastWords }, async (driver) => {
    await expect(
      driver.write("INSERT INTO notes VALUES (3)"),
    ).rejects.toMatchObject({
      message: expect.stringContaining("may or may not"),
    });
  });
});

it("確定のときの誤りは、そのまま伝える", async () => {
  await server.run(
    "CREATE TABLE once (id int UNIQUE DEFERRABLE INITIALLY DEFERRED); INSERT INTO once VALUES (1)",
  );
  await expect(
    createPostgres(server.admin).write("INSERT INTO once VALUES (1)"),
  ).rejects.toMatchObject({
    message: expect.stringContaining("unique constraint"),
  });
});

it("大きな値の行は、少しずつ読む", async () => {
  await through({}, async (driver, events) => {
    const { rows, more } = await driver.read(
      {
        sql: "SELECT i, repeat('x', 1000000) FROM generate_series(1, 60) AS i",
      },
      {},
      { offset: 2, limit: 50 },
    );
    expect(rows.map(([id]) => Number(id))).toEqual(
      Array.from({ length: 50 }, (_, index) => index + 3),
    );
    expect(more).toBe(true);
    const sizes = events.map((event) =>
      Number(/FETCH FORWARD (\d+)/.exec(event)?.[1] ?? 0),
    );
    expect(Math.max(...sizes)).toBeLessThanOrEqual(16);
  });
});

it("パスワードのない接続で、環境変数のパスワードを送らない", async () => {
  const sent: string[] = [];
  const sockets: Socket[] = [];
  const fake = createServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    socket.once("data", () => {
      // 暗号化しないパスワードを求める
      socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3]));
      socket.once("data", (data: Buffer) => {
        sent.push(data.toString("latin1"));
        socket.destroy();
      });
    });
  });
  fake.listen(0, "127.0.0.1");
  await once(fake, "listening");
  const address = fake.address();
  if (address === null || typeof address === "string")
    throw new Error("ポートを決められません");
  vi.stubEnv("PGPASSWORD", "from-environment");
  try {
    await expect(
      createPostgres({
        ...server.admin,
        port: address.port,
        password: "",
      }).read({ sql: "SELECT 1" }, {}, PAGE),
    ).rejects.toMatchObject({ code: "connect" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).not.toContain("from-environment");
  } finally {
    vi.unstubAllEnvs();
    for (const socket of sockets) socket.destroy();
    fake.close();
  }
});

it("PostgreSQL: 文字にできない長さの値は、プロセスを落とさずに断る", async () => {
  for (const run of [
    (sql: string) => createPostgres(server.admin).read({ sql }, {}, PAGE),
    (sql: string) => createPostgres(server.admin).write(sql),
  ])
    await expect(
      run("SELECT convert_to(repeat('x', 270000000), 'UTF8')"),
    ).rejects.toMatchObject({ code: "too-large" });
}, 60_000);
