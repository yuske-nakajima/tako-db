import { expect, it } from "vitest";
import { csvCell, toCsv } from "../src/csv.js";

it.each([
  [null, ""],
  ["", '""'],
  [1.5, "1.5"],
  ["-1.50", "-1.50"],
  ["=1+1", "'=1+1"],
  ["+a", "'+a"],
  ["-a", "'-a"],
  ["@a", "'@a"],
  ["\t=1", "'\t=1"],
  ['a"b,c', '"a""b,c"'],
  ["a\nb", '"a\nb"'],
  [{ hex: "00ff", bytes: 2 }, "\\x00ff"],
])("値を CSV にする: %j", (cell, expected) => {
  expect(csvCell(cell)).toBe(expected);
});

it("列の名前にも、同じ守りをかける", () => {
  expect(
    toCsv({
      columns: [{ name: "=a", type: "" }],
      rows: [["x"]],
      more: false,
    }),
  ).toBe("\uFEFF'=a\r\nx\r\n");
});
