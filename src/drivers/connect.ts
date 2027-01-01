import type { Connection } from "../connections.js";
import type { Driver } from "./driver.js";
import { createPostgres } from "./postgres.js";
import { createSqlite } from "./sqlite.js";

export function connect(connection: Connection): Driver {
  switch (connection.kind) {
    case "sqlite":
      return createSqlite(connection.file);
    case "postgresql":
      return createPostgres(connection);
  }
}
