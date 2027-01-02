import { mkdtempSync } from "node:fs";
import { createServer, type Server, request as send } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connections } from "../src/connections.js";
import { createHandler } from "../src/handler.js";
import { History } from "../src/history.js";

let server: Server;
let origin: string;
let directory: string;

beforeEach(async () => {
  directory = mkdtempSync(path.join(os.tmpdir(), "tako-db-"));
  const handle = createHandler({
    web: {
      pane: "<script>first()</script>",
      mermaid: Buffer.from("mermaid"),
    },
    connections: new Connections(directory),
    history: new History(directory),
  });
  server = createServer((request, response) => void handle(request, response));
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const file = path.join(directory, "shop.db");
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO t VALUES (1, 'Ann'), (2, '=1+1')",
  );
  db.close();
  await post("save", {
    connection: { kind: "sqlite", name: "shop", writable: false, file },
    previous: null,
  });
});
afterEach(() => {
  server.closeAllConnections();
  server.close();
});

const post = (
  action: string,
  body: unknown,
  headers: Record<string, string> = { origin },
  init: RequestInit = {},
) =>
  fetch(`${origin}/api/${action}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    ...init,
  });

describe("依頼の確かめ", () => {
  it("違う Origin と Host、ほかのサイトからの要求を断る", async () => {
    const wrong: Record<string, string>[] = [
      {},
      { origin: "http://evil.example" },
    ];
    for (const headers of wrong)
      expect((await post("connections", {}, headers)).status).toBe(403);
    const status = await new Promise((resolve) => {
      send(
        `${origin}/pane`,
        { headers: { host: "evil.example" } },
        ({ statusCode }) => resolve(statusCode),
      ).end();
    });
    expect(status).toBe(403);
    expect(
      (
        await fetch(`${origin}/mermaid.min.js`, {
          headers: { "sec-fetch-site": "cross-site" },
        })
      ).status,
    ).toBe(403);
  });

  it("GET では API を動かさず、知らない依頼と壊れた本文を断る", async () => {
    expect((await fetch(`${origin}/api/connections`)).status).toBe(405);
    expect((await post("write", {})).status).toBe(404);
    expect((await post("rows", {})).status).toBe(400);
    expect((await post("rows", {}, { origin }, { body: "{" })).status).toBe(
      400,
    );
  });

  it("画面では、埋め込んだスクリプトだけを動かし、外へ送らせない", async () => {
    const response = await fetch(`${origin}/pane`);
    const policy = response.headers.get("content-security-policy");
    expect(policy).toMatch(/script-src 'self' 'sha256-[^']+';/);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("connect-src 'self'");
  });
});

describe("読み取り", () => {
  const rows = (source: object, more: object = {}) =>
    post("rows", {
      connection: "shop",
      source,
      view: {},
      offset: 0,
      limit: 10,
      ...more,
    });

  it("行、件数、構造を返す", async () => {
    const table = { table: "t", schema: null };
    expect(await (await rows(table)).json()).toMatchObject({
      rows: [
        [1, "Ann"],
        [2, "=1+1"],
      ],
    });
    expect(
      await (await post("count", { connection: "shop", ...table })).json(),
    ).toEqual({ count: 2 });
    expect(
      await (await post("schema", { connection: "shop" })).json(),
    ).toMatchObject({ tables: [{ name: "t" }] });
  });

  it("変える SQL を断り、理由を返す。頼まれたものだけを履歴に残す", async () => {
    const response = await rows({ sql: "DELETE FROM t" }, { record: true });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "not-read" });
    await rows({ sql: "SELECT 1" });
    const list = await post("history", { connection: "shop" });
    expect(await list.json()).toMatchObject([
      { sql: "DELETE FROM t", by: "user" },
    ]);
  });

  it("CSV は、受けた依頼で 1 度だけ取り出せる", async () => {
    const { ticket } = await (
      await post("export", {
        connection: "shop",
        source: { table: "t", schema: null },
        view: {},
      })
    ).json();
    const page = await fetch(`${origin}/export/${ticket}`);
    expect(await page.text()).toContain(`url=/file/${ticket}"`);
    const response = await fetch(`${origin}/file/${ticket}`);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(await response.text()).toContain("2,'=1+1\r\n");
    expect((await fetch(`${origin}/file/${ticket}`)).status).toBe(404);
    expect((await fetch(`${origin}/export/%22%3E`)).status).toBe(404);
  });

  it("CSV にできなければ、理由を読める形で示す", async () => {
    const { ticket } = await (
      await post("export", {
        connection: "shop",
        source: { sql: "SELECT * FROM missing" },
        view: {},
      })
    ).json();
    const response = await fetch(`${origin}/file/${ticket}`);
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toContain("text/plain");
    expect(response.headers.get("content-disposition")).toBeNull();
    expect(await response.text()).toBe("no such table: missing");
  });

  it("画面が待つのをやめたら、クエリを止める", async () => {
    const abort = new AbortController();
    const running = post(
      "rows",
      {
        connection: "shop",
        source: {
          sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n",
        },
        view: {},
        offset: 0,
        limit: 1,
        record: true,
      },
      { origin },
      { signal: abort.signal },
    );
    setTimeout(() => abort.abort(), 300);
    await expect(running).rejects.toThrow();
    await vi.waitFor(async () => {
      const list = await post("history", { connection: "shop" });
      expect(await list.json()).toMatchObject([
        { error: "The query was cancelled." },
      ]);
    });
  });
});

it("壊れた設定の中身を、ログと返事に出さない", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { writeFileSync } = await import("node:fs");
  writeFileSync(path.join(directory, "connections.json"), "[private-word");
  const response = await post("connections", {});
  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("private");
  expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  log.mockRestore();
});
