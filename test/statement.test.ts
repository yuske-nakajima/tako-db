import { expect, it } from "vitest";
import { trimEnd } from "../src/drivers/statement.js";

it.each([
  ["SELECT 1 ;; ", "SELECT 1"],
  ["SELECT 1; -- a;\n/* b */", "SELECT 1"],
  ["SELECT '-- a;'", "SELECT '-- a;'"],
  ["SELECT 1 /* a */ + 2;", "SELECT 1 /* a */ + 2"],
  ["SELECT 'it''s;' ;", "SELECT 'it''s;'"],
  ["SELECT $a$ ; $a$ ;", "SELECT $a$ ; $a$"],
  ["-- だけ", ""],
])("末尾の ; とコメントだけを外す: %s", (sql, expected) => {
  expect(trimEnd(sql)).toBe(expected);
});
