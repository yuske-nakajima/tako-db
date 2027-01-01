import type { Cell } from "../../messages.js";
import { cellText } from "../cell.js";
import { button, copyText, element } from "../dom.js";
import { messages } from "../language.js";

/** JSON なら、読みやすく整える。 */
function pretty(text: string): string {
  if (!/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** 1 つの値をすべて見る欄。 */
export class ValuePanel {
  readonly element = element("aside", { className: "value", hidden: true });

  constructor(private readonly onClose: () => void) {}

  show(name: string, cell: Cell): void {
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
        button(messages.copy, () => void copyText(text)),
        close,
      ),
      element("pre", {}, pretty(text)),
    );
    this.element.hidden = false;
    close.focus();
  }

  hide(): void {
    this.element.hidden = true;
  }
}
