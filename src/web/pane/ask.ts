import { sendTakoMessage } from "@yuske-nakajima/tako-plugin-kit";
import { button, element, isComposing, need } from "../dom.js";
import { messages } from "../language.js";
import type { Selection } from "./selection.js";

/** 会話に送る値の長さ。 */
const MAX_VALUE = 2000;

export interface Place extends Selection {
  connection: string;
  table: string | null;
  sql: string | null;
}

/** 会話に送る文。選んだ場所を、Claude がツールで読み直せる形で添える。 */
export function askText(
  question: string,
  { connection, table, sql, value, sort, filters }: Place,
): string {
  const line = (label: string, content: unknown) =>
    `- ${label}: ${JSON.stringify(content)}`;
  return [
    question.trim() || messages.askDefault,
    "",
    `${messages.askContext}:`,
    line(messages.connection, connection),
    ...(table ? [line(messages.askTable, table)] : []),
    ...(sql ? [line("SQL", sql)] : []),
    ...(sort
      ? [
          `${line(messages.askSort, sort.column)} ${sort.descending ? "DESC" : "ASC"}`,
        ]
      : []),
    ...filters.map(({ column, text }) =>
      line(messages.askFilter, { [column]: text }),
    ),
    ...(value
      ? [
          `- ${messages.askRow}: ${value.row}`,
          ...(Object.keys(value.key).length > 0
            ? [line(messages.askKey, value.key)]
            : []),
          line(messages.column, value.column),
          line(messages.askValue, value.text.slice(0, MAX_VALUE)),
        ]
      : []),
  ].join("\n");
}

/** 選んだ場所について、開いている会話で聞く欄。 */
export class Ask {
  readonly #form = need<HTMLFormElement>("ask");
  readonly #place = element("span", { className: "hint" });

  constructor(private readonly getPlace: () => Place | null) {
    const input = element("textarea");
    input.rows = 1;
    input.placeholder = messages.askPlaceholder;
    input.setAttribute("aria-label", messages.askPlaceholder);
    const send = button(messages.ask, () => {}, { className: "primary" });
    send.type = "submit";
    this.#place.setAttribute("role", "status");
    this.#form.append(input, send, this.#place);
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || isComposing(event)) return;
      event.preventDefault();
      this.#form.requestSubmit();
    });
    this.#form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const place = this.getPlace();
      if (!place || send.disabled) return;
      send.disabled = true;
      const isSent = await sendTakoMessage(askText(input.value, place));
      send.disabled = false;
      this.#place.textContent = isSent ? messages.asked : messages.notSent;
      if (isSent) input.value = "";
    });
  }

  /** 何について聞くのかを示す。 */
  update(): void {
    const place = this.getPlace();
    this.#form.hidden = place === null;
    if (!place) return;
    const { connection, table, sql, value } = place;
    this.#place.textContent = [
      connection,
      ...(table ? [table] : []),
      ...(sql ? [messages.query] : []),
      ...(value ? [`${messages.askRow} ${value.row}`, value.column] : []),
    ].join(" › ");
  }
}
