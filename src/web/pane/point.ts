import {
  listenTakoPoint,
  showTakoHighlight,
  type TakoPointRequest,
} from "@yuske-nakajima/tako-plugin-kit";
import { parseTarget, type Target } from "../../target.js";
import { need } from "../dom.js";
import type { App } from "./app.js";
import type { ResultPanel } from "./result.js";

/** 行と列を、表の中で探す。列だけなら見出しを返す。 */
function findCell(
  { grid }: ResultPanel,
  { row, column }: Target,
): HTMLElement | null {
  const index =
    column === undefined
      ? null
      : grid.columns.findIndex(({ name }) => name === column);
  if (index === -1 || (row !== undefined && row > grid.rows.length))
    return null;
  const position = row === undefined ? null : row - 1;
  if (position !== null) grid.select({ row: position, column: index ?? 0 });
  return grid.find(position, index);
}

/** 対象を開き、光らせる要素を返す。 */
async function open(app: App, target: Target): Promise<HTMLElement | null> {
  const { connection } = target;
  if ("sql" in target) {
    if (!(await app.open({ connection, tab: "query" }))) return null;
    if (app.location.connection !== connection) return null;
    // ツールの許可を通っていない SQL を、指し示しで実行させない
    const entries = await app.query.readHistory();
    if (!entries.some(({ sql, error }) => sql === target.sql && !error))
      return null;
    // 行の番号は、並べ替えのない今のデータで数える
    if (!(await app.query.run(target.sql, false))) return null;
    return findCell(app.query.result, target);
  }
  const { schema, table, column, row } = target;
  // 列だけなら、型やキーの見える構造を開く
  const tab = row === undefined && column !== undefined ? "structure" : "data";
  const find = async () => {
    // 行の番号は、主キーの順に並んだ今のデータで数える
    app.forgetData();
    const places = schema === undefined ? [null, "public"] : [schema];
    for (const place of places) {
      await app.open({ connection, schema: place, table, tab }, true);
      if (app.location.connection !== connection) return false;
      if (app.table) return true;
    }
    return false;
  };
  if (!(await find())) {
    // 作ったばかりのテーブルを、画面がまだ読んでいないことがある
    await app.refresh();
    if (!(await find())) return null;
  }
  if (tab === "data") return findCell(app.data, target);
  return need("content").querySelector<HTMLElement>(
    `[data-column="${CSS.escape(column ?? "")}"]`,
  );
}

let clear: (() => void) | undefined;

export async function point(
  app: App,
  { target: text, kind, style, message }: TakoPointRequest,
): Promise<boolean> {
  const target = parseTarget(text);
  const found = target && (await open(app, target));
  if (!found) return false;
  clear?.();
  clear = undefined;
  if (kind === "highlight")
    clear = showTakoHighlight(found, { style, message });
  else found.scrollIntoView({ block: "nearest" });
  return true;
}

/** Claude の指し示しを受ける。前の依頼が終わってから、次に取りかかる。 */
export function listenPoint(app: App, ready: Promise<unknown>): void {
  let last: Promise<unknown> = ready;
  const run = (request: TakoPointRequest): Promise<boolean> => {
    const next = last.then(() => point(app, request));
    last = next.catch((error) => app.fail(error));
    return next;
  };
  listenTakoPoint({ "db.navigate": run, "db.highlight": run });
}
