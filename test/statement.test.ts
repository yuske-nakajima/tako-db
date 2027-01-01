import { expect, it } from "vitest";
import { type Dialect, trimEnd, trimStart } from "../src/drivers/sql-tokens.js";

const BOTH: Dialect[] = ["sqlite", "postgresql"];

it.each<[string, string, Dialect[]]>([
  ["SELECT 1 ;; ", "SELECT 1", BOTH],
  ["SELECT 1; -- a;\n/* b */", "SELECT 1", BOTH],
  ["SELECT '-- a;'", "SELECT '-- a;'", BOTH],
  ["SELECT 1 /* a */ + 2;", "SELECT 1 /* a */ + 2", BOTH],
  ["SELECT 'it''s;' ;", "SELECT 'it''s;'", BOTH],
  ["-- だけ", "", BOTH],
  ["SELECT $a$ ; $a$ ;", "SELECT $a$ ; $a$", ["postgresql"]],
  ["SELECT E'a\\'; --' ;", "SELECT E'a\\'; --'", ["postgresql"]],
  ["SELECT date'a\\';", "SELECT date'a\\'", ["postgresql"]],
  ["SELECT 1 /* a /* b */ ; */ ;", "SELECT 1", ["postgresql"]],
  ["SELECT a$b$ ; -- $b$", "SELECT a$b$", ["postgresql"]],
  ["SELECT 1 -- a\r+ 1;", "SELECT 1 -- a\r+ 1", ["postgresql"]],
  ["SELECT 1 -- a\r+ 1;", "SELECT 1", ["sqlite"]],
  ["SELECT [a;--];", "SELECT [a;--]", ["sqlite"]],
  ["SELECT 1 /* a /* b */ + 1;", "SELECT 1 /* a /* b */ + 1", ["sqlite"]],
])("末尾の ; とコメントだけを外す: %s", (sql, expected, dialects) => {
  for (const dialect of dialects) expect(trimEnd(sql, dialect)).toBe(expected);
});

it("先頭のコメントを、データベースと同じ範囲で外す", () => {
  const nested = "/* a /* b */ explain */ COPY a TO 'b'";
  expect(trimStart(nested, "postgresql")).toBe("COPY a TO 'b'");
  expect(trimStart(nested, "sqlite")).toBe("explain */ COPY a TO 'b'");
  expect(trimStart("--a\rCOPY a", "postgresql")).toBe("COPY a");
});

it("長い文でも、失敗しない", () => {
  const long = `SELECT '${"a''".repeat(300_000)}'`;
  for (const dialect of BOTH) expect(trimEnd(`${long};`, dialect)).toBe(long);
});
