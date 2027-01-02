import type { ResultColumn, View } from "../messages.js";
import { button, element, isComposing } from "./dom.js";
import { messages } from "./language.js";

/** 打ち終わるのを待つ時間。 */
const TYPING_MS = 350;

interface HeadEvents {
  /** 省くと、並べ替えられない。 */
  onSort?: ((sort: View["sort"]) => void) | undefined;
  onFilter?: ((filters: NonNullable<View["filters"]>) => void) | undefined;
  /** 絞り込みの欄に打った。onFilter は、打ち終わるのを待ってから呼ぶ。 */
  onTyping?: (() => void) | undefined;
  onResize: (index: number, change: number) => void;
}

/** 列の境目をつかんで、幅を変える。 */
function createHandle(onResize: (change: number) => void): HTMLElement {
  const handle = element("span", { className: "grid-handle" });
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    let last = event.clientX;
    const move = ({ clientX }: PointerEvent) => {
      onResize(clientX - last);
      last = clientX;
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener(
      "lostpointercapture",
      () => handle.removeEventListener("pointermove", move),
      { once: true },
    );
  });
  return handle;
}

/** 並べ替えなし → 小さい順 → 大きい順 → なし、と切り替える。 */
function nextSort(sort: View["sort"], column: number): View["sort"] {
  if (sort?.column !== column) return { column, descending: false };
  return sort.descending ? undefined : { column, descending: true };
}

/** 列の名前、並べ替え、絞り込みの欄。 */
export function createHead(
  columns: ResultColumn[],
  view: View,
  isFiltering: boolean,
  { onSort, onFilter, onTyping, onResize }: HeadEvents,
): HTMLDivElement {
  const inputs = columns.map(({ name }, index) => {
    const input = element("input");
    input.type = "search";
    input.setAttribute("aria-label", messages.filterColumn(name));
    input.value =
      view.filters?.find(({ column }) => column === index)?.text ?? "";
    return input;
  });
  const head = element("div", { className: "grid-head" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const apply = () => {
    clearTimeout(timer);
    // 打ち終わるのを待つ間に、別の表の見出しに替わっている
    if (!head.parentNode) return;
    onFilter?.(
      inputs.flatMap(({ value: text }, column) =>
        text ? [{ column, text }] : [],
      ),
    );
  };
  for (const input of inputs) {
    input.addEventListener("input", (event) => {
      clearTimeout(timer);
      onTyping?.();
      if (!(event as InputEvent).isComposing)
        timer = setTimeout(apply, TYPING_MS);
    });
    input.addEventListener("compositionend", apply);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !isComposing(event)) apply();
    });
  }

  head.setAttribute("role", "row");
  head.append(element("div", { className: "grid-number" }));
  columns.forEach(({ name, type }, index) => {
    const isSorted = view.sort?.column === index;
    const order = isSorted ? (view.sort?.descending ? " ↓" : " ↑") : "";
    const label = button(`${name}${order}`, () =>
      onSort?.(nextSort(view.sort, index)),
    );
    label.disabled = !onSort;
    const cell = element(
      "div",
      { className: "grid-column", title: `${name} ${type}`.trim() },
      label,
      isFiltering && onFilter ? (inputs[index] ?? null) : null,
      createHandle((change) => onResize(index, change)),
    );
    cell.setAttribute("role", "columnheader");
    cell.setAttribute(
      "aria-sort",
      isSorted ? (view.sort?.descending ? "descending" : "ascending") : "none",
    );
    head.append(cell);
  });
  return head;
}
