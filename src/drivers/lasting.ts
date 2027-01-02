import { trimStart } from "./sql-tokens.ts";

/** 書き込みは 1 文ごとに接続して確定する。設定やトランザクションの文は、次の文に効かない。 */
export const NO_EFFECT =
  "This statement has no effect here: every write runs on its own connection and commits by itself. Transactions and settings do not carry over to the next call.";

/** PostgreSQL が返す、実行した文の種類。 */
export const isPassingCommand = (command: string) =>
  /^(?:BEGIN|START|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|SET|RESET|DISCARD|PREPARE|DEALLOCATE|DECLARE|LISTEN|UNLISTEN|LOAD|LOCK)$/.test(
    command,
  );

/** 値がファイルに残るか、ファイルを変える PRAGMA。 */
const LASTING_PRAGMA =
  /^(?:user_version|application_id|schema_version|incremental_vacuum|optimize)$/i;

function pragmaName(text: string): string {
  const take = (from: string) => {
    const rest = trimStart(from, "sqlite");
    const name = /^\w*/.exec(rest)?.[0] ?? "";
    return { name, rest: trimStart(rest.slice(name.length), "sqlite") };
  };
  const { name, rest } = take(text);
  return rest.startsWith(".") ? take(rest.slice(1)).name : name;
}

/** SQLite の文が、接続を閉じると消えることだけをするか。 */
export function isPassing(sql: string): boolean {
  const text = trimStart(sql, "sqlite");
  const word = /^\w*/.exec(text)?.[0] ?? "";
  if (/^pragma$/i.test(word))
    return !LASTING_PRAGMA.test(pragmaName(text.slice(word.length)));
  return /^(?:begin|commit|end|rollback|savepoint|release|attach|detach)$/i.test(
    word,
  );
}
