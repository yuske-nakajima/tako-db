import type { App } from "./app.js";
import type { Place } from "./ask.js";
import { NO_SELECTION } from "./selection.js";
import { fullName } from "./structure.js";

/** 会話で聞くときに添える、今の場所。 */
export function placeOf({ location, table, data, query }: App): Place | null {
  const { connection, tab } = location;
  if (!connection) return null;
  if (tab === "query")
    return {
      connection,
      table: null,
      sql: query.sql,
      ...query.result.selection,
    };
  return {
    connection,
    table: table && fullName({ schema: table.schema, table: table.name }),
    sql: null,
    ...(tab === "data" && table ? data.selection : NO_SELECTION),
  };
}
