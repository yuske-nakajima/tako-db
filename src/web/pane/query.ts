import type { HistoryEntry } from "../../messages.js";
import { button, element, isComposing } from "../dom.js";
import { messages } from "../language.js";
import { request } from "./request.js";
import { ResultPanel, type RowsHandlers } from "./result.js";

/** SQL の入力欄、履歴、結果。 */
export class QueryPanel {
  readonly #input = element("textarea");
  readonly #history = element("details", { className: "history" });
  readonly #entries = element("div");
  readonly #shown = element("p", { className: "hint shown", hidden: true });
  readonly result: ResultPanel;
  readonly element: HTMLElement;
  /** 最後に実行した SQL。 */
  sql: string | null = null;
  #connection: string | null = null;

  constructor(handlers: RowsHandlers) {
    this.result = new ResultPanel(handlers);
    this.#input.rows = 5;
    this.#input.spellcheck = false;
    this.#input.placeholder = messages.sql;
    this.#input.setAttribute("aria-label", messages.sql);
    this.#input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
      if (isComposing(event)) return;
      event.preventDefault();
      void this.run();
    });
    this.#history.append(
      element("summary", {}, messages.history),
      this.#entries,
    );
    this.#history.addEventListener("toggle", () => void this.#list());
    this.element = element(
      "div",
      { className: "query" },
      this.#input,
      element(
        "div",
        { className: "bar" },
        button(messages.run, () => void this.run(), { className: "primary" }),
      ),
      this.#history,
      this.#shown,
      this.result.element,
    );
  }

  /** 接続を替える。前の接続の結果を残さない。 */
  reset(connection: string | null): void {
    if (connection === this.#connection) return;
    this.#connection = connection;
    this.sql = null;
    this.#shown.hidden = true;
    this.result.clear();
    this.#history.open = false;
  }

  /** @param record 利用者が実行したクエリとして、履歴に残すか */
  async run(sql = this.#input.value, record = true): Promise<boolean> {
    if (!this.#connection || sql.trim() === "") return false;
    const { value } = this.#input;
    // 書きかけの SQL は残し、何の結果かを結果の上に示す
    const isDraft = value.trim() !== "" && value !== this.sql;
    if (!isDraft) this.#input.value = sql;
    this.#shown.hidden = this.#input.value === sql;
    this.#shown.replaceChildren(
      messages.lastRun,
      " ",
      element("code", {}, sql),
    );
    this.sql = sql;
    this.#history.open = false;
    const shown = this.result.show({
      connection: this.#connection,
      source: { sql },
      key: [],
      record,
    });
    if (record) this.result.choose();
    return shown;
  }

  readHistory(): Promise<HistoryEntry[]> {
    return request("history", { connection: this.#connection });
  }

  async #list(): Promise<void> {
    if (!this.#history.open || !this.#connection) return;
    const entries = await this.readHistory().catch(() => []);
    this.#entries.replaceChildren(
      ...(entries.length === 0
        ? [element("p", { className: "hint" }, messages.noHistory)]
        : entries.map(({ sql, by, error, at }) => {
            const item = button("", () => {
              this.#input.value = sql;
              this.#history.open = false;
              this.#input.focus();
            });
            item.title = `${new Date(at).toLocaleString()}${error ? `\n${error}` : ""}`;
            item.append(
              element("code", {}, sql.replace(/\s+/g, " ").slice(0, 200)),
              element(
                "span",
                { className: error ? "error" : "hint" },
                [by === "claude" ? messages.byClaude : "", error ? "!" : ""]
                  .filter(Boolean)
                  .join(" "),
              ),
            );
            return item;
          })),
    );
  }
}
