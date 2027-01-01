import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { Cell, Rows, View } from "../../messages.js";
import { cellText, copyCell, cutNote } from "../cell.js";
import { need } from "../dom.js";
import { Grid, type Position } from "../grid.js";
import { isJapanese, messages } from "../language.js";
import { pickFull } from "../same-row.js";

/** 続きを読めなかったあと、次に試すまでの時間。 */
const RETRY_MS = 1000;

document.documentElement.lang = isJapanese ? "ja" : "en";
const app = new App({ name: "tako-db", version: "1.0.0" });
const status = need("status");
const value = need("value");
let source: { connection: string; sql: string } | null = null;
/** 示している行の並べ替え。 */
let sort: View["sort"] | null = null;
let more = false;
let turn = 0;
let isReading = false;
let opening = 0;
let failedAt = 0;

async function read(
  offset: number,
  order: typeof sort,
  full = false,
): Promise<Rows> {
  const { content, isError } = await app.callServerTool({
    name: "read_rows",
    arguments: {
      ...source,
      offset,
      ...(order
        ? { sort: order, columns: grid.columns.map(({ name }) => name) }
        : {}),
      ...(full ? { full } : {}),
    },
  });
  const [item] = content;
  const text = item?.type === "text" ? item.text : "";
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

async function load(offset: number, order = sort): Promise<void> {
  const now = ++turn;
  isReading = true;
  status.textContent = messages.loading;
  try {
    const page = await read(offset, order);
    if (now !== turn) return;
    more = page.more;
    sort = order;
    if (offset === 0)
      grid.setColumns(page.columns, page.rows, sort ? { sort } : {});
    grid.setRows(
      offset === 0 ? page.rows : [...grid.rows, ...page.rows],
      offset > 0,
    );
    status.textContent =
      grid.rows.length === 0
        ? messages.noRows
        : messages.rows(grid.rows.length, more);
  } catch (error) {
    if (now !== turn) return;
    failedAt = Date.now();
    status.textContent = (error as Error).message;
  } finally {
    if (now === turn) isReading = false;
  }
}

async function readFull({ row, column }: Position): Promise<Cell> {
  const shown = grid.rows[row] ?? [];
  const cell = shown[column] ?? null;
  if (cell === null || typeof cell !== "object") return cell;
  const full = pickFull(shown, await read(row, sort, true), column, []);
  if (full === undefined) throw new Error(messages.errors.moved);
  return full;
}

const fail = (error: Error) => {
  status.textContent = error.message;
};

const grid = new Grid({
  onSort: (next) => void load(0, next ?? null),
  onMore: () => {
    // 失敗の知らせを出すと表の高さが変わり、すぐにまた呼ばれる
    if (more && !isReading && Date.now() - failedAt > RETRY_MS)
      void load(grid.rows.length);
  },
  onSelect: () => {
    opening += 1;
    value.hidden = true;
  },
  onOpen: (position) => {
    opening += 1;
    const now = opening;
    void readFull(position)
      .then((cell) => {
        if (now !== opening) return;
        value.textContent = cellText(cell);
        const note = cutNote(cell);
        if (note) status.textContent = note;
        value.hidden = false;
      })
      .catch(fail);
  },
  onCopy: (position) =>
    void readFull(position)
      .then(copyCell)
      .then((text) => {
        status.textContent = text;
      })
      .catch(fail),
});
document.body.prepend(grid.element);

function applyContext({ theme, styles }: Partial<McpUiHostContext>) {
  if (theme) applyDocumentTheme(theme);
  if (styles?.variables) applyHostStyleVariables(styles.variables);
}

app.addEventListener("hostcontextchanged", applyContext);
app.addEventListener("toolinput", ({ arguments: input = {} }) => {
  source = { connection: String(input.connection), sql: String(input.sql) };
});
app.addEventListener("toolresult", ({ content, isError }) => {
  const [item] = content ?? [];
  if (isError) {
    grid.element.hidden = true;
    status.textContent = item?.type === "text" ? item.text : messages.failed;
  } else if (source) void load(0);
});

await app.connect();
applyContext(app.getHostContext() ?? {});
