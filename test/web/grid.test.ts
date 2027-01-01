// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import type { Cell, View } from "../../src/messages.js";
import { Grid } from "../../src/web/grid.js";

const events = {
  onSort: vi.fn(),
  onFilter: vi.fn(),
  onMore: vi.fn(),
  onSelect: vi.fn(),
  onOpen: vi.fn(),
  onCopy: vi.fn(),
};
const columns = [
  { name: "id", type: "INTEGER" },
  { name: "name", type: "TEXT" },
];
const rows = (count: number): Cell[][] =>
  Array.from({ length: count }, (_, index) => [index, `name ${index}`]);
let grid: Grid;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 280,
  });
  grid = new Grid(events);
  document.body.replaceChildren(grid.element);
  grid.setColumns(columns, rows(50), {});
  grid.setRows(rows(100_000));
});
const press = (key: string, more: KeyboardEventInit = {}) =>
  grid.element.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, ...more }),
  );
const shown = () => grid.element.querySelectorAll(".grid-row").length;
const head = (view: View) => grid.setColumns(columns, [], view);

it("10 万行でも、見えている行だけを置く", () => {
  expect(shown()).toBe(20);
  grid.element.scrollTop = 28 * 50_000;
  grid.draw();
  expect(shown()).toBe(30);
  expect(document.getElementById("cell-50000-1")?.textContent).toBe(
    "name 50000",
  );
});

it("描き直しても要素を使い回し、指した行は見えなくなっても残す", () => {
  const cell = grid.find(5, 1);
  grid.select({ row: 5, column: 1 });
  grid.draw();
  expect(document.getElementById("cell-5-1")).toBe(cell);
  grid.element.scrollTop = 28 * 1000;
  grid.draw();
  expect(cell?.isConnected).toBe(true);
  expect(shown()).toBe(31);
});

it("行を入れ替えたら、前の行を残さない", () => {
  grid.find(5, 1);
  grid.setRows([["a", "b"]]);
  expect(shown()).toBe(1);
  expect(grid.element.textContent).not.toContain("name 5");
});

it("キーで移り、開き、コピーする", () => {
  press("ArrowDown");
  press("ArrowRight");
  press("ArrowRight");
  expect(grid.selected).toEqual({ row: 0, column: 1 });
  press("PageDown");
  expect(grid.selected).toEqual({ row: 8, column: 1 });
  expect(grid.element.getAttribute("aria-activedescendant")).toBe("cell-8-1");
  expect(
    grid.element.querySelectorAll('.grid-cell[aria-selected="true"]'),
  ).toHaveLength(1);
  press("Enter");
  press("c", { metaKey: true });
  press("c");
  expect(events.onOpen).toHaveBeenCalledWith({ row: 8, column: 1 });
  expect(events.onCopy).toHaveBeenCalledTimes(1);
});

it("見出しで並べ替え、矢印と焦点を見出しに残す", () => {
  const button = () =>
    grid.element.querySelectorAll<HTMLElement>(".grid-column button")[1];
  button()?.focus();
  button()?.click();
  expect(events.onSort).toHaveBeenLastCalledWith({
    column: 1,
    descending: false,
  });
  head({ sort: { column: 1, descending: false } });
  expect(button()?.textContent).toBe("name ↑");
  expect(document.activeElement).toBe(button());
  button()?.click();
  expect(events.onSort).toHaveBeenLastCalledWith({
    column: 1,
    descending: true,
  });
  head({ sort: { column: 1, descending: true } });
  button()?.click();
  expect(events.onSort).toHaveBeenLastCalledWith(undefined);
});

it("変換の途中では絞り込まず、欄の入力を読み直しで消さない", () => {
  vi.useFakeTimers();
  grid.toggleFilters({});
  const input = grid.element.querySelectorAll("input")[1];
  if (!input) throw new Error("欄がない");
  input.focus();
  input.value = "に";
  input.dispatchEvent(new InputEvent("input", { isComposing: true }));
  vi.runAllTimers();
  expect(events.onFilter).not.toHaveBeenCalled();
  input.value = "日";
  input.dispatchEvent(new CompositionEvent("compositionend"));
  expect(events.onFilter).toHaveBeenCalledWith([
    { column: "name", text: "日" },
  ]);
  head({ filters: [{ column: "name", text: "日" }] });
  expect(document.activeElement).toBe(input);
  vi.useRealTimers();
});

it("値の中の HTML を動かさず、NULL と空文字を見分ける", () => {
  grid.setRows([
    ["<img src=x>", null],
    ["", { text: "abc", length: 9 }],
  ]);
  expect(grid.element.querySelector("img")).toBeNull();
  const text = (id: string) => document.getElementById(id)?.textContent;
  expect(text("cell-0-1")).toBe("NULL");
  expect(text("cell-1-0")).toBe('""');
  expect(text("cell-1-1")).toContain("9");
});
