import type { Cell } from "../../messages.js";
import { cellText, cutNote } from "../cell.js";
import { button, copyText, element } from "../dom.js";
import { messages } from "../language.js";

const TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]|[^\s{}[\],:"]+/g;

/** JSON なら、数の書き方や重なった名前を変えずに、字下げだけを付ける。 */
export function pretty(text: string): string {
  if (!/^\s*[[{]/.test(text)) return text;
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  let depth = 0;
  let last = "";
  let result = "";
  const line = () => `\n${"  ".repeat(depth)}`;
  for (const [token] of text.matchAll(TOKEN)) {
    const isClose = token === "}" || token === "]";
    const isEmpty = isClose && (last === "{" || last === "[");
    if (isClose) depth -= 1;
    if (isClose ? !isEmpty : last === "{" || last === "[" || last === ",")
      result += line();
    result += token === ":" ? ": " : token;
    if (token === "{" || token === "[") depth += 1;
    last = token;
  }
  return result;
}

/** 1 つの値をすべて見る欄。 */
export class ValuePanel {
  readonly element = element("aside", { className: "value", hidden: true });

  #turn = 0;

  constructor(private readonly onClose: () => void) {}

  /** 読み終わる前に、別の値を選ぶか開いたら、示さない。 */
  async open(name: string, read: () => Promise<Cell>): Promise<void> {
    this.#turn += 1;
    const turn = this.#turn;
    try {
      const cell = await read();
      if (turn === this.#turn) this.#show(name, cell);
    } catch (error) {
      if (turn === this.#turn) throw error;
    }
  }

  #show(name: string, cell: Cell): void {
    const text = cellText(cell);
    const close = button(
      "×",
      () => {
        this.hide();
        this.onClose();
      },
      { name: messages.dismiss },
    );
    this.element.replaceChildren(
      element(
        "header",
        {},
        element("strong", {}, name),
        element("span", { className: "hint" }, cutNote(cell) ?? ""),
        button(messages.copy, () => void copyText(text)),
        close,
      ),
      element("pre", {}, pretty(text)),
    );
    this.element.hidden = false;
    close.focus();
  }

  hide(): void {
    this.#turn += 1;
    this.element.hidden = true;
  }
}
