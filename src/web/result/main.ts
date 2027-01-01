import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { Rows, View } from "../../messages.js";
import { cellText } from "../cell.js";
import { copyText, need } from "../dom.js";
import { Grid, type Position } from "../grid.js";
import { isJapanese, messages } from "../language.js";

document.documentElement.lang = isJapanese ? "ja" : "en";
const app = new App({ name: "tako-db", version: "1.0.0" });
const status = need("status");
const value = need("value");
let source: { connection: string; sql: string } | null = null;
let sort: View["sort"];
let more = false;
let turn = 0;
let isReading = false;

async function read(offset: number, full = false): Promise<Rows> {
  const { content, isError } = await app.callServerTool({
    name: "read_rows",
    arguments: {
      ...source,
      offset,
      ...(sort ? { sort } : {}),
      ...(full ? { full } : {}),
    },
  });
  const [item] = content;
  const text = item?.type === "text" ? item.text : "";
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

async function load(offset: number): Promise<void> {
  const now = ++turn;
  isReading = true;
  status.textContent = messages.loading;
  try {
    const page = await read(offset);
    if (now !== turn) return;
    more = page.more;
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
    more = false;
    status.textContent = (error as Error).message;
  } finally {
    if (now === turn) isReading = false;
  }
}

async function fullText({ row, column }: Position): Promise<string> {
  const cell = grid.rows[row]?.[column] ?? null;
  const isCut = cell !== null && typeof cell === "object";
  return cellText(
    isCut ? ((await read(row, true)).rows[0]?.[column] ?? null) : cell,
  );
}

const grid = new Grid({
  onSort: (next) => {
    sort = next;
    void load(0);
  },
  onMore: () => {
    if (more && !isReading) void load(grid.rows.length);
  },
  onSelect: () => {
    value.hidden = true;
  },
  onOpen: (position) =>
    void fullText(position)
      .then((text) => {
        value.textContent = text;
        value.hidden = false;
      })
      .catch((error: Error) => {
        status.textContent = error.message;
      }),
  onCopy: (position) =>
    void fullText(position)
      .then(copyText)
      .then((isCopied) => {
        status.textContent = isCopied ? messages.copied : messages.notCopied;
      })
      .catch((error: Error) => {
        status.textContent = error.message;
      }),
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
