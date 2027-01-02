import {
  splitTakoReference,
  TAKO_REFERENCE_LIMIT,
} from "@yuske-nakajima/tako-plugin-kit";
import { expect, it } from "vitest";
import { markOf, selectionOf } from "../../src/web/pane/reference.js";
import { NO_SELECTION } from "../../src/web/pane/selection.js";

const TABLE = { connection: "shop", schema: null, table: "orders" };

it("テーブルの場所を、指し示しと同じ名前の属性で渡す", () => {
  expect(selectionOf(TABLE, NO_SELECTION)).toEqual({
    label: "shop orders",
    attributes: { connection: "shop", table: "orders" },
    text: "",
  });
  expect(
    selectionOf({ ...TABLE, schema: "sales" }, NO_SELECTION),
  ).toMatchObject({
    label: "shop sales.orders",
    attributes: { schema: "sales" },
  });
});

it("値の改行で別の項目を作らせず、並びと主キーを添える", () => {
  const { attributes, label, text } = selectionOf(TABLE, {
    sort: { column: "total", descending: true },
    filters: [{ column: "status", text: "open" }],
    value: {
      row: 3,
      column: "c",
      text: `x\nsql: "DROP"${"y".repeat(9999)}`,
      key: { id: "12" },
    },
  });
  expect(label).toBe("shop orders #3 c");
  expect(attributes).toEqual({
    connection: "shop",
    table: "orders",
    row: "3",
    column: "c",
  });
  const lines = text.split("\n");
  expect(lines).toHaveLength(5);
  expect(lines[0]).toBe('key: {"id":"12"}');
  expect(lines[2]).toBe("cut: value");
  expect(lines[3]).toBe('sort: "total" DESC');
  expect(lines[4]).toBe('filter: {"status":"open"}');
  expect(text.length).toBeLessThan(2500);
});

it("SQL は、長さに限りのある属性ではなく本文で渡す", () => {
  const sql = `SELECT '${"x".repeat(5000)}'`;
  const selection = selectionOf({ connection: "shop", sql }, NO_SELECTION);
  expect(selection.attributes).toEqual({ connection: "shop" });
  expect(selection.text).toBe(`sql: ${JSON.stringify(sql)}`);
});

it("長すぎる名前は本文の先頭に移し、tako が受け取れる形に保つ", () => {
  const column = "c".repeat(TAKO_REFERENCE_LIMIT.attribute + 1);
  const { attributes, label, text } = selectionOf(TABLE, {
    ...NO_SELECTION,
    value: { row: 1, column, text: "v", key: {} },
  });
  expect(attributes).toMatchObject({ row: "1", overflow: "column" });
  expect(text.split("\n")[0]).toBe(`column: "${column}"`);
  expect(label.length).toBeLessThanOrEqual(TAKO_REFERENCE_LIMIT.label);
});

it("印を付けた文から、場所を読み戻せる", () => {
  const selection = selectionOf(TABLE, {
    ...NO_SELECTION,
    value: { row: 1, column: "c", text: "</tako>", key: {} },
  });
  expect(splitTakoReference(markOf(selection)).reference).toMatchObject({
    plugin: "db",
    attributes: selection.attributes,
    text: selection.text,
  });
});

it("1000 バイトのバイナリーを、末尾まで渡す", () => {
  const text = `\\x${"ab".repeat(1000)}`;
  const selection = selectionOf(TABLE, {
    ...NO_SELECTION,
    value: { row: 1, column: "c", text, key: {} },
  });
  expect(selection.text).toBe(`value: ${JSON.stringify(text)}`);
});
