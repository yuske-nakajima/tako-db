import type { Rows, Schema, Source, View } from "../../messages.js";
import { messages } from "../language.js";

export async function request<T>(
  action: string,
  body: object = {},
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(value.message), { code: value.code });
  return value as T;
}

const isAbort = (error: unknown) =>
  (error as Error | null)?.name === "AbortError";

/** データベースが返した理由は、そのまま見せる。 */
export function reasonOf(error: unknown): string {
  const { code = "", message } = error as { code?: string; message: string };
  if (isAbort(error)) return messages.errors.cancelled ?? "";
  if (code === "query" || code === "connect") return message;
  return messages.errors[code] ?? messages.failed;
}

export interface RowsRequest {
  connection: string;
  source: Source;
  view: View;
  offset: number;
  limit: number;
  full?: boolean;
  record?: boolean;
}

export const readRows = (body: RowsRequest, signal?: AbortSignal) =>
  request<Rows>("rows", body, signal);
export const readSchema = (connection: string, signal?: AbortSignal) =>
  request<Schema>("schema", { connection }, signal);
