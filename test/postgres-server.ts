import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { PostgresConnection } from "../src/connections.js";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  if (address === null || typeof address === "string")
    throw new Error("ポートを決められません");
  return address.port;
}

export interface TestServer {
  /** 管理者の接続。 */
  admin: PostgresConnection;
  /** 守りを通らずに、そのまま実行する。 */
  run: (sql: string) => Promise<Record<string, unknown>[]>;
  stop: () => Promise<void>;
}

/** 本物の PostgreSQL を、一時的な場所で動かす。 */
export async function startPostgres(): Promise<TestServer> {
  const password = randomUUID();
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir: path.join(
      mkdtempSync(path.join(os.tmpdir(), "tako-db-pg-")),
      "data",
    ),
    user: "admin_user",
    password,
    port,
    persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  const client = server.getPgClient();
  await client.connect();
  return {
    admin: {
      kind: "postgresql",
      name: "test",
      writable: true,
      host: "127.0.0.1",
      port,
      database: "postgres",
      user: "admin_user",
      password,
      ssl: "disable",
    },
    run: async (sql) => (await client.query(sql)).rows,
    stop: async () => {
      await client.end();
      await server.stop();
    },
  };
}
