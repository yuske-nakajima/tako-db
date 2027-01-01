import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { Connections, toInfo } from "../src/connections.js";

let directory: string;
let connections: Connections;
const WORD = "private-word";
const remote = {
  kind: "postgresql",
  name: "remote",
  writable: false,
  host: "db.example",
  port: 5432,
  database: "shop",
  user: "reader",
  ssl: "verify",
};

beforeEach(() => {
  directory = path.join(
    mkdtempSync(path.join(os.tmpdir(), "tako-db-")),
    "data",
  );
  connections = new Connections(directory);
});

it("本人だけが読めるファイルに置く", async () => {
  expect(await connections.list()).toEqual([]);
  await connections.save({ ...remote, password: WORD }, null);
  expect(readdirSync(directory)).toEqual(["connections.json"]);
  const mode = (file: string) => statSync(file).mode & 0o777;
  expect(mode(path.join(directory, "connections.json"))).toBe(0o600);
  expect(mode(directory)).toBe(0o700);
});

it("画面に見せる形に、パスワードを含めない", async () => {
  await connections.save({ ...remote, password: WORD }, null);
  const info = (await connections.list()).map(toInfo);
  expect(info).toEqual([{ ...remote, hasPassword: true }]);
  expect(JSON.stringify(info)).not.toContain(WORD);
});

it("パスワードを省くと、送り先が同じときだけ、覚えているものを使う", async () => {
  await connections.save({ ...remote, password: WORD }, null);
  await connections.save({ ...remote, name: "new", writable: true }, "remote");
  expect(await connections.list()).toEqual([
    { ...remote, name: "new", writable: true, password: WORD },
  ]);
  for (const change of [
    { host: "other.example" },
    { port: 1 },
    { user: "x" },
    { ssl: "disable" },
  ])
    await expect(
      connections.save({ ...remote, ...change }, "new"),
    ).rejects.toMatchObject({ code: "password" });
});

it("重なる名前と、正しくない内容を断る", async () => {
  const local = { kind: "sqlite", name: "a", writable: false, file: "/a.db" };
  await connections.save(local, null);
  await expect(connections.save(local, null)).rejects.toMatchObject({
    code: "exists",
  });
  for (const wrong of [
    null,
    { ...local, name: " " },
    { ...local, name: "b", file: "relative.db" },
    { ...remote, port: 0 },
  ])
    await expect(connections.save(wrong, null)).rejects.toMatchObject({
      code: "invalid",
    });
  await expect(connections.save(local, "missing")).rejects.toMatchObject({
    code: "not-found",
  });
});

it("同時に足しても、どちらも残る", async () => {
  await Promise.all(
    ["a", "b", "c"].map((name) =>
      connections.save(
        { kind: "sqlite", name, writable: false, file: "/a.db" },
        null,
      ),
    ),
  );
  expect(await connections.list()).toHaveLength(3);
  await connections.remove("b");
  expect((await connections.list()).map(({ name }) => name)).toEqual([
    "a",
    "c",
  ]);
});

it("壊れたファイルの中身を、エラーの文に入れない", async () => {
  await connections.save({ ...remote, password: WORD }, null);
  writeFileSync(
    path.join(directory, "connections.json"),
    `[{"password":"${WORD}"`,
  );
  await expect(connections.list()).rejects.toThrow(
    /^接続の一覧の形が違います$/,
  );
});
