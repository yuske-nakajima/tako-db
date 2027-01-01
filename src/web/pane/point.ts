import {
  listenTakoPoint,
  showTakoHighlight,
  type TakoPointRequest,
} from "@yuske-nakajima/tako-plugin-kit";
import { parseTarget, type Target } from "../../target.js";
import { need } from "../dom.js";
import type { App } from "./app.js";
import type { Tab } from "./location.js";
import { request } from "./request.js";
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

type Found = "found" | "missing" | "failed";

/** スキーマを省いたら、ないものと public の順に探す。 */
async function openTable(
  app: App,
  { connection, schema, table }: Extract<Target, { table: string }>,
  tab: Tab,
): Promise<Found> {
  for (const place of schema === undefined ? [null, "public"] : [schema]) {
    const change = { connection, schema: place, table, tab };
    if (await app.open(change, true)) return "found";
    if (app.location.connection !== connection) return "missing";
    // 行を読めなかったか、待つ間に利用者が別のテーブルを開いた
    if (app.table) return "failed";
  }
  return "missing";
}

/** 対象を開き、光らせる要素を返す。行の番号は、並べ替えのない今のデータで数える。 */
async function open(app: App, target: Target): Promise<HTMLElement | null> {
  const { connection } = target;
  const sql = "sql" in target ? target.sql : null;
  const { hasRun, lastAt } = await request<{ hasRun: boolean; lastAt: number }>(
    "point",
    { connection, sql },
  );
  if (sql !== null) {
    // ツールの許可を通っていない SQL を、指し示しで実行させない
    if (!hasRun) return null;
    if (!(await app.open({ connection, tab: "query" }))) return null;
    if (app.location.connection !== connection) return null;
    const { query } = app;
    const isShown = query.sql === sql && query.result.isFresh(lastAt);
    if (!isShown && !(await query.run(sql, false))) return null;
    return findCell(query.result, target);
  }
  if (!("table" in target)) return null;
  const { column, row } = target;
  // 列だけなら、型やキーの見える構造を開く
  const tab = row === undefined && column !== undefined ? "structure" : "data";
  if (!app.data.isFresh(lastAt)) app.forgetData();
  let found = await openTable(app, target, tab);
  if (found === "missing") {
    // 作ったばかりのテーブルを、画面がまだ読んでいないことがある
    await app.refresh();
    found = await openTable(app, target, tab);
  }
  if (found !== "found") return null;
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
