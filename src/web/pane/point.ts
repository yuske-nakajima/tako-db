import {
  listenTakoPoint,
  showTakoHighlight,
  type TakoPointRequest,
} from "@yuske-nakajima/tako-plugin-kit";
import { parseTarget, type Target } from "../../target.js";
import { need } from "../dom.js";
import type { App } from "./app.js";
import { PointQueue } from "./point-queue.js";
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

/**
 * テーブルを開き、光らせる要素を返す。スキーマを省いたら、ないものと public の順に探す。
 * @returns 見つからなければ null。構造か行を読めないか、待つ間に利用者が別の場所を開いたら false
 */
async function openTable(
  app: App,
  target: Extract<Target, { table: string }>,
): Promise<HTMLElement | null | false> {
  const { connection, schema, table, column, row } = target;
  // 列だけなら、型やキーの見える構造を開く
  const tab = row === undefined && column !== undefined ? "structure" : "data";
  const before = app.location;
  for (const place of schema === undefined ? [null, "public"] : [schema]) {
    const change = {
      connection,
      schema: place,
      table,
      tab,
      // 利用者が開いている場所を指しても、利用者が選んだままにする
      pointed:
        before.pointed ||
        before.connection !== connection ||
        before.schema !== place ||
        before.table !== table,
    } as const;
    if (await app.open(change, true))
      return tab === "data"
        ? findCell(app.data, target)
        : need("content").querySelector<HTMLElement>(
            `[data-column="${CSS.escape(column ?? "")}"]`,
          );
    // つながらない接続を読み直しても、待つだけになる
    if (app.location.connection !== connection || !app.isLoaded || app.table)
      return false;
  }
  return null;
}

/** 対象を開き、光らせる要素を返す。行の番号は、並べ替えのない今のデータで数える。 */
async function open(app: App, target: Target): Promise<HTMLElement | null> {
  const { connection } = target;
  // 知らない接続のまま開くと、初めの接続に移ってしまう
  if (!(await app.known.has(connection))) return null;
  const sql = "sql" in target ? target.sql : null;
  const { hasRun, lastAt } = await request<{ hasRun: boolean; lastAt: number }>(
    "point",
    { connection, sql },
  );
  if (sql !== null) {
    // ツールの許可を通っていない SQL を、指し示しで実行させない
    if (!hasRun) return null;
    const isSame = app.location.connection === connection;
    const moved = isSame ? {} : { schema: null, table: null, pointed: true };
    if (!(await app.open({ connection, tab: "query", ...moved }))) return null;
    if (app.location.connection !== connection) return null;
    const { query } = app;
    const isShown = query.sql === sql && query.result.isFresh(lastAt);
    if (!isShown && !(await query.run(sql, false))) return null;
    // 読む間に、利用者が別の場所を開いている
    const { location } = app;
    if (location.tab !== "query" || location.connection !== connection)
      return null;
    return findCell(query.result, target);
  }
  if (!("table" in target)) return null;
  app.forget(lastAt);
  const found = await openTable(app, target);
  if (found !== null) return found || null;
  // ほかのプログラムが作ったテーブルや列を、画面がまだ読んでいないことがある
  await app.refresh();
  return (await openTable(app, target)) || null;
}

let clear: (() => void) | undefined;

export async function point(
  app: App,
  { target: text, kind, style, message }: TakoPointRequest,
  isLate: () => boolean,
): Promise<boolean> {
  const target = parseTarget(text);
  const found = target && (await open(app, target));
  if (!found || (kind === "highlight" && isLate())) return false;
  clear?.();
  clear = undefined;
  if (kind === "highlight")
    clear = showTakoHighlight(found, { style, message });
  else found.scrollIntoView({ block: "nearest" });
  return true;
}

/** Claude の指し示しを受ける。 */
export function listenPoint(app: App, ready: Promise<unknown>): void {
  const queue = new PointQueue(ready, {
    run: (request, isLate) => point(app, request, isLate),
    stop: () => app.stop(),
    fail: (error) => app.fail(error),
  });
  const run = (request: TakoPointRequest) => queue.add(request);
  listenTakoPoint({ "db.navigate": run, "db.highlight": run });
}
