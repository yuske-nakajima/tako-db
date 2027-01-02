import type { Cell, Schema, Table } from "../../messages.js";
import { button, element } from "../dom.js";
import { Grid } from "../grid.js";
import { editConnection } from "../pane/form.js";
import { createStructure } from "../pane/structure.js";
import { ValuePanel } from "../pane/value.js";

export interface Sample {
  name: string;
  create: () => HTMLElement;
}

const ORDERS: Table = {
  schema: null,
  name: "orders",
  kind: "table",
  columns: [
    ["id", "INTEGER", 1],
    ["customer_id", "INTEGER", 0],
    ["note", "TEXT", 0],
  ].map(([name, type, primaryKey]) => ({
    name: String(name),
    type: String(type),
    nullable: primaryKey === 0,
    primaryKey: Number(primaryKey),
    default: null,
  })),
  indexes: [{ name: "by_customer", columns: ["customer_id"], unique: false }],
  foreignKeys: [
    {
      columns: ["customer_id"],
      schema: null,
      table: "customers",
      references: ["id"],
    },
  ],
};
const SCHEMA: Schema = {
  tables: [ORDERS, { ...ORDERS, name: "customers", foreignKeys: [] }],
};
const ROWS: Cell[][] = Array.from({ length: 30 }, (_, index) => [
  index + 1,
  (index % 5) + 1,
  index % 3 === 0 ? null : `Order ${index + 1}`,
]);

function tab(label: string, pressed: boolean): HTMLButtonElement {
  const created = button(label, () => {});
  created.setAttribute("aria-pressed", String(pressed));
  return created;
}

/** 画面の部品の見本。 */
export const SAMPLES: Sample[] = [
  {
    name: "Buttons",
    create: () => {
      const disabled = button("Disabled", () => {});
      disabled.disabled = true;
      return element(
        "div",
        { className: "group" },
        button("Copy", () => {}),
        button("Run", () => {}, { className: "primary" }),
        button("+", () => {}),
        disabled,
      );
    },
  },
  {
    name: "Fields",
    create: () => {
      const text = element("input");
      text.placeholder = "Filter";
      const sql = element("textarea");
      sql.value = "SELECT * FROM orders";
      const choice = element("select", {}, element("option", {}, "shop"));
      return element("div", { className: "group" }, choice, text, sql);
    },
  },
  {
    name: "Tabs",
    create: () =>
      element(
        "div",
        { className: "tabs" },
        tab("Data", true),
        tab("Structure", false),
      ),
  },
  {
    name: "Table list",
    create: () => {
      const selected = button("orders", () => {});
      selected.setAttribute("aria-current", "true");
      const list = element(
        "nav",
        {},
        element(
          "div",
          { className: "list" },
          button("customers", () => {}),
          selected,
          button("monthly_sales", () => {}, { className: "view" }),
        ),
      );
      list.id = "tables";
      return list;
    },
  },
  {
    name: "Rows",
    create: () => {
      const grid = new Grid({
        onSort: () => {},
        onFilter: () => {},
        onMore: () => {},
        onSelect: () => {},
        onOpen: () => {},
        onCopy: () => {},
      });
      grid.setColumns(ORDERS.columns, ROWS, {
        sort: { column: 0, descending: false },
      });
      grid.setRows(ROWS);
      grid.select({ row: 1, column: 2 });
      return element("div", { className: "result" }, grid.element);
    },
  },
  {
    name: "Value",
    create: () => {
      const panel = new ValuePanel(() => {});
      void panel.open("payload", async () => '{"total":12,"items":[1,2]}');
      return element("div", { className: "result" }, panel.element);
    },
  },
  {
    name: "Structure",
    create: () => createStructure(ORDERS, SCHEMA, () => {}),
  },
  {
    name: "Connection dialog",
    create: () =>
      element(
        "div",
        { className: "group" },
        button("Open", () => void editConnection(null)),
      ),
  },
  {
    name: "Messages",
    create: () =>
      element(
        "div",
        {},
        element("p", { className: "hint" }, "30 rows"),
        element("p", { className: "error" }, "Could not connect."),
      ),
  },
];
