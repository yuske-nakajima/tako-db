import type { PostgresConnection } from "../connections.js";
import { DbError } from "./driver.js";

const codeOf = (error: unknown) =>
  String((error as { code?: unknown } | null)?.code ?? "");

/** 元の文には、ホスト、ユーザー、データベースの名前が入る。 */
export function connectError(error: unknown): DbError {
  const reason = (() => {
    switch (codeOf(error)) {
      case "28P01":
      case "28000":
        return "The server rejected the sign-in.";
      case "3D000":
        return "The database does not exist.";
      case "53300":
        return "The server has too many connections.";
      case "ENOTFOUND":
      case "EAI_AGAIN":
        return "The host was not found.";
      case "ECONNREFUSED":
        return "The server refused the connection.";
      default:
        return /ssl|certificate/i.test((error as Error).message)
          ? "The SSL setting does not match the server."
          : /password/i.test((error as Error).message)
            ? "The server rejected the sign-in."
            : "The server did not answer.";
    }
  })();
  return new DbError("connect", `Could not connect. ${reason}`);
}

/**
 * データベースのエラーの文から、接続先の情報を消す。
 * パスワードは、文に入らない。SQL にある名前を隠すと、接続先と同じかどうかを教えてしまう。
 */
export function queryError(
  error: unknown,
  { host, user }: PostgresConnection,
  sql: string,
): DbError {
  const message = [host, user]
    .filter((word) => !sql.toLowerCase().includes(word.toLowerCase()))
    .reduce(
      (text, word) => {
        const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return text.replace(
          new RegExp(`(?<![\\w])${escaped}(?![\\w])`, "g"),
          "***",
        );
      },
      (error as Error).message,
    );
  return new DbError("query", message);
}
