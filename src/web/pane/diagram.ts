import type { Schema, Table } from "../../messages.js";
import { button, element } from "../dom.js";
import { messages } from "../language.js";
import { diagramText, neighbors } from "./diagram-text.js";

/** これより多いと、描くのに時間がかかり、読めない。 */
const MAX_TABLES = 60;

interface Mermaid {
  initialize: (config: object) => void;
  render: (id: string, text: string) => Promise<{ svg: string }>;
}

let loading: Promise<Mermaid> | undefined;

/** 大きいので、初めて図を開いたときに読む。 */
function loadMermaid(): Promise<Mermaid> {
  loading ??= new Promise<Mermaid>((resolve, reject) => {
    const script = element("script");
    script.src = "/mermaid.min.js";
    script.onload = () =>
      resolve((window as unknown as { mermaid: Mermaid }).mermaid);
    script.onerror = () => {
      loading = undefined;
      reject(new Error("mermaid を読めません"));
    };
    document.head.append(script);
  });
  return loading;
}

export function themeVariables(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const color = (name: string) =>
    style.getPropertyValue(`--tako-color-${name}`).trim();
  const colors = {
    background: color("background"),
    primaryColor: color("surface"),
    primaryTextColor: color("text"),
    primaryBorderColor: color("border"),
    lineColor: color("text-muted"),
    textColor: color("text"),
    tertiaryColor: color("background"),
    rowOdd: color("background"),
    rowEven: color("surface"),
  };
  // 空の値を渡すと、mermaid が色を計算できずに失敗する
  return Object.fromEntries(Object.entries(colors).filter(([, v]) => v));
}

/** ER 図。テーブルを選んでいれば、つながりのあるものだけを示す。 */
export class Diagram {
  readonly element = element("div", { className: "diagram" });
  #turn = 0;
  #scale = 1;

  constructor(
    private readonly events: {
      onPick: (table: Table) => void;
      onAll: () => void;
    },
  ) {}

  async show(schema: Schema, center: Table | null): Promise<void> {
    const turn = ++this.#turn;
    const tables = center
      ? neighbors(schema, center)
      : schema.tables.filter(({ kind }) => kind === "table");
    const canvas = element("div", { className: "canvas" });
    const zoom = (rate: number) => {
      this.#scale = Math.min(4, Math.max(0.2, this.#scale * rate));
      this.#resize(canvas);
    };
    this.element.replaceChildren(
      element(
        "div",
        { className: "bar" },
        element("span", { className: "hint status" }, center?.name ?? ""),
        center ? button(messages.allTables, this.events.onAll) : null,
        button("−", () => zoom(1 / 1.25), { name: messages.zoomOut }),
        button("+", () => zoom(1.25), { name: messages.zoomIn }),
      ),
      canvas,
    );
    if (tables.length === 0 || tables.length > MAX_TABLES) {
      canvas.textContent =
        tables.length === 0
          ? messages.noTables
          : messages.tooManyTables(tables.length);
      return;
    }
    canvas.textContent = messages.loading;
    const mermaid = await loadMermaid();
    if (turn !== this.#turn) return;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      // 失敗したときの絵を、ページに残さない
      suppressErrorRendering: true,
      theme: "base",
      themeVariables: themeVariables(),
      maxTextSize: 1_000_000,
      maxEdges: 5000,
      er: { useMaxWidth: false },
    });
    const { svg } = await mermaid.render(
      `diagram-${turn}`,
      diagramText(tables),
    );
    if (turn !== this.#turn) return;
    // mermaid の strict が、名前に入った HTML を無害にしている
    canvas.innerHTML = svg;
    this.#resize(canvas);
    this.#listen(canvas, tables, center);
  }

  #resize(canvas: HTMLElement): void {
    const svg = canvas.querySelector("svg");
    const width = svg?.viewBox.baseVal.width;
    if (!svg || !width) return;
    svg.style.maxWidth = "none";
    svg.style.width = `${width * this.#scale}px`;
    svg.style.height = "auto";
  }

  #listen(canvas: HTMLElement, tables: Table[], center: Table | null): void {
    for (const node of canvas.querySelectorAll<SVGGElement>("g.node")) {
      const table = tables[Number(/(?:^|-)t(\d+)(?:-|$)/.exec(node.id)?.[1])];
      if (!table) continue;
      node.classList.add("table");
      node.classList.toggle("center", table === center);
      node.setAttribute("tabindex", "0");
      node.setAttribute("role", "button");
      node.setAttribute("aria-label", table.name);
      const pick = () => this.events.onPick(table);
      node.addEventListener("click", pick);
      node.addEventListener("keydown", ({ key }) => {
        if (key === "Enter") pick();
      });
    }
  }
}
