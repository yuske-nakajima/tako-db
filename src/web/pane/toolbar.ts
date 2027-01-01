import type { ConnectionInfo } from "../../messages.js";
import { button, element, need } from "../dom.js";
import { messages } from "../language.js";
import type { Tab } from "./location.js";

const TABS: Tab[] = ["data", "structure", "diagram", "query"];

/** 接続と見せ方を選ぶ欄。 */
export class Toolbar {
  readonly #select = element("select");
  readonly #edit: HTMLButtonElement;
  readonly #refresh: HTMLButtonElement;
  readonly #tabs: HTMLElement;

  constructor(events: {
    onConnect: (name: string) => void;
    onTab: (tab: Tab) => void;
    onRefresh: () => void;
    onEdit: (isNew: boolean) => void;
  }) {
    this.#select.setAttribute("aria-label", messages.connection);
    this.#select.addEventListener("change", () =>
      events.onConnect(this.#select.value),
    );
    this.#edit = button("⚙", () => events.onEdit(false), {
      name: messages.editConnection,
    });
    this.#refresh = button("↻", events.onRefresh, { name: messages.refresh });
    this.#tabs = element(
      "div",
      { className: "tabs" },
      ...TABS.map((tab) => {
        const item = button(messages[tab], () => events.onTab(tab));
        item.dataset.tab = tab;
        return item;
      }),
    );
    need("toolbar").append(
      element(
        "div",
        { className: "group" },
        this.#select,
        button("+", () => events.onEdit(true), {
          name: messages.addConnection,
        }),
        this.#edit,
        this.#refresh,
      ),
      this.#tabs,
    );
  }

  show(connections: ConnectionInfo[], current: string | null, tab: Tab): void {
    this.#select.replaceChildren(
      ...connections.map(({ name }) => new Option(name, name)),
    );
    this.#select.value = current ?? "";
    for (const part of [this.#select, this.#edit, this.#refresh, this.#tabs])
      part.hidden = current === null;
    for (const item of this.#tabs.querySelectorAll("button"))
      item.setAttribute("aria-pressed", String(item.dataset.tab === tab));
  }
}
