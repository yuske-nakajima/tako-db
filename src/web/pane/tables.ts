import type { Schema, Table } from "../../messages.js";
import { button, element, need } from "../dom.js";
import { messages } from "../language.js";

/** テーブルの一覧。スキーマがあれば、その名前で分ける。 */
export class TableList {
  readonly #panel = need("tables");
  readonly #filter = element("input");
  readonly #list = element("div", { className: "list" });
  #tables: Table[] = [];
  #selected: Table | null = null;

  constructor(private readonly onPick: (table: Table) => void) {
    this.#filter.type = "search";
    this.#filter.placeholder = messages.findTable;
    this.#filter.setAttribute("aria-label", messages.findTable);
    this.#filter.addEventListener("input", () => this.#render());
    this.#panel.setAttribute("aria-label", messages.tables);
    this.#panel.append(this.#filter, this.#list);
  }

  show(schema: Schema | null): void {
    this.#panel.hidden = schema === null;
    this.#tables = schema?.tables ?? [];
    this.#render();
  }

  select(table: Table | null): void {
    this.#selected = table;
    // 絞り込みで隠れているものを選んだら、見えるようにする
    if (table && !this.#isShown(table)) this.#filter.value = "";
    this.#render();
    this.#list
      .querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }

  #isShown({ name }: Table): boolean {
    return name.toLowerCase().includes(this.#filter.value.trim().toLowerCase());
  }

  #render(): void {
    const found = this.#tables.filter((table) => this.#isShown(table));
    const groups = Map.groupBy(found, ({ schema }) => schema);
    this.#list.replaceChildren(
      ...[...groups].flatMap(([schema, tables]) => [
        ...(schema === null ? [] : [element("h3", {}, schema)]),
        ...tables.map((table) => {
          const item = button(table.name, () => this.onPick(table), {
            className: table.kind,
          });
          item.title = table.name;
          item.setAttribute("aria-current", String(table === this.#selected));
          return item;
        }),
      ]),
      ...(found.length === 0
        ? [element("p", { className: "hint" }, messages.noTables)]
        : []),
    );
  }
}
