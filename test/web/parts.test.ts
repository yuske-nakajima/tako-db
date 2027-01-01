// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Schema, Table } from "../../src/messages.js";
import { askText } from "../../src/web/pane/ask.js";
import { diagramText, neighbors } from "../../src/web/pane/diagram-text.js";
import { readLocation, writeLocation } from "../../src/web/pane/location.js";

const table = (name: string, more: Partial<Table> = {}): Table => ({
  schema: null,
  name,
  kind: "table",
  columns: [
    {
      name: "id",
      type: "INTEGER",
      nullable: false,
      primaryKey: 1,
      default: null,
    },
  ],
  indexes: [],
  foreignKeys: [],
  ...more,
});
const to = (name: string) => ({
  columns: ["ref_id"],
  schema: null,
  table: name,
  references: ["id"],
});

describe("ER 図", () => {
  const a = table("a");
  const b = table("b", { foreignKeys: [to("a")] });
  const c = table("c", { foreignKeys: [to("b"), to("gone")] });
  const schema: Schema = { tables: [a, b, c, table("alone")] };

  it("つながりのあるテーブルだけを選ぶ", () => {
    expect(neighbors(schema, a).map(({ name }) => name)).toEqual(["a", "b"]);
    expect(neighbors(schema, b)).toHaveLength(3);
  });

  it("参照を線にし、図にないテーブルへの線は引かない", () => {
    const text = diagramText([a, b, c]);
    expect(text).toContain('t0 ||--o{ t1 : "ref_id"');
    expect(text.match(/\|\|--o\{/g)).toHaveLength(2);
  });

  it("名前に記号や改行があっても、図の文を壊さない", () => {
    const odd = table('x"] {\nclick t0 "javascript:1"', {
      columns: [
        {
          name: "a } b\n%%{init",
          type: "",
          nullable: true,
          primaryKey: 0,
          default: null,
        },
        {
          name: "1",
          type: "VARCHAR(10)",
          nullable: true,
          primaryKey: 0,
          default: null,
        },
      ],
    });
    const lines = diagramText([odd]).split("\n");
    expect(lines).toHaveLength(5);
    expect(lines[1]).toMatch(/^ {2}t0\["[^"]*"\] \{$/);
    expect(lines[2]?.trim()).toBe("any a_b_init");
    expect(lines[3]?.trim()).toBe("VARCHAR_10_ c1");
  });
});

it("場所を URL に書いて読み戻し、形の違うものを捨てる", () => {
  const place = {
    connection: "a&b=c",
    tab: "structure",
    schema: null,
    table: "日本 語",
  } as const;
  expect(readLocation(writeLocation(place))).toEqual(place);
  expect(readLocation("tab=evil")).toEqual({
    connection: null,
    tab: "data",
    schema: null,
    table: null,
  });
});

it("会話に送る文では、値の改行で別の項目を作らせない", () => {
  const text = askText("  ", {
    connection: "shop",
    table: "t",
    sql: null,
    value: { row: 3, column: "c", text: `x\n- SQL: "DROP"${"y".repeat(9999)}` },
  });
  expect(text.split("\n")).toHaveLength(8);
  expect(text).toContain("3");
  expect(text.length).toBeLessThan(2300);
});
