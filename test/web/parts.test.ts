// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { Schema, Table } from "../../src/messages.js";
import { themeVariables } from "../../src/web/pane/diagram.js";
import { diagramText, neighbors } from "../../src/web/pane/diagram-text.js";
import { readLocation, writeLocation } from "../../src/web/pane/location.js";
import { pretty } from "../../src/web/pane/value.js";
import { pickFull } from "../../src/web/same-row.js";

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
    expect(lines[3]?.trim()).toBe("VARCHAR_10_ _1");
  });

  it("どの名前でも、mermaid が読める", async () => {
    const { default: mermaid } = await import("mermaid");
    const names = [
      "pk",
      "FK",
      "uk",
      "pk2",
      "pk-x",
      "pkあ",
      "direction TB",
      "x²",
      "全角　空白",
      "🐙",
      "a~b~c",
      "%%{init: {}}%%",
      "title",
      "end",
      "}",
      "",
    ];
    const column = { nullable: true, primaryKey: 1, default: null };
    for (const name of names)
      await mermaid.parse(
        diagramText([
          table(name, {
            columns: [
              { ...column, name, type: "int" },
              { ...column, name: "TB", type: name },
            ],
            foreignKeys: [{ ...to(name), columns: [name] }],
          }),
        ]),
      );
  });
});

it("場所を URL に書いて読み戻し、形の違うものを捨てる", () => {
  const place = {
    connection: "a&b=c",
    tab: "structure",
    schema: null,
    table: "日本 語",
    pointed: true,
  } as const;
  expect(readLocation(writeLocation(place))).toEqual(place);
  expect(readLocation("tab=evil")).toEqual({
    connection: null,
    tab: "data",
    schema: null,
    table: null,
    pointed: false,
  });
});

it("JSON の数と重なった名前を変えずに、字下げする", () => {
  const text =
    '{"id":12345678901234567890,"a":[1.10,{}],"a":"x, \\"{y","b":[]}';
  expect(pretty(text)).toBe(`{
  "id": 12345678901234567890,
  "a": [
    1.10,
    {}
  ],
  "a": "x, \\"{y",
  "b": []
}`);
  expect(pretty("[not json")).toBe("[not json");
});

it("読み直した行が示している行と違えば、値を返さない", () => {
  const long = "a".repeat(2000);
  const shown = [1, { text: long.slice(0, 1000), length: 2000 }];
  const page = (...row: (string | number)[]) => ({
    columns: [],
    rows: [row],
    more: false,
  });
  expect(pickFull(shown, page(1, long), 1, [0])).toBe(long);
  expect(pickFull(shown, page(2, long), 1, [0])).toBeUndefined();
  expect(pickFull(shown, page(1, `${long}b`), 1, [0])).toBeUndefined();
  expect(pickFull(shown, { ...page(), rows: [] }, 1, [0])).toBeUndefined();
  // 主キーでない列は、読むたびに変わってもよい
  expect(pickFull(shown, page(2, long), 1, [])).toBe(long);
});

it("暗い配色でも、行の背景をテーマの色にする", async () => {
  const { default: mermaid } = await import("mermaid");
  const colors = {
    background: "#0f1417",
    surface: "#161d22",
    text: "#e6edf2",
    "text-muted": "#8a9aa5",
    border: "#2a363e",
  };
  const { style } = document.documentElement;
  for (const [name, color] of Object.entries(colors))
    style.setProperty(`--tako-color-${name}`, color);
  mermaid.initialize({ theme: "base", themeVariables: themeVariables() });
  const { rowOdd, rowEven } =
    mermaid.mermaidAPI.getConfig().themeVariables ?? {};
  expect([rowOdd, rowEven]).toEqual([colors.background, colors.surface]);
});
