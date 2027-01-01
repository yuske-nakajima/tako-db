import { z } from "zod";

/** 1 度に返す行数。 */
const MAX_ROWS = 500;

const name = z.string().min(1).max(100);
const column = z.string().max(1000);
const source = z.union([
  z.object({ table: column, schema: column.nullable() }),
  z.object({ sql: z.string().max(1_000_000) }),
]);
const view = z.object({
  sort: z
    .object({
      column: z.number().int().min(0).max(10_000),
      descending: z.boolean(),
    })
    .optional(),
  key: z.array(column).max(100).optional(),
  filters: z
    .array(
      z.object({
        column: z.number().int().min(0).max(10_000),
        text: z.string().max(10_000),
      }),
    )
    .max(100)
    .optional(),
  // 名前を付けていない式の列は、式の全体が名前になる
  columns: z.array(z.string().max(1_000_000)).max(10_000).optional(),
});
const reading = z.object({ connection: name, source, view });
export const INPUTS = {
  export: reading,
  rows: reading.extend({
    offset: z.number().int().min(0),
    limit: z.number().int().min(1).max(MAX_ROWS),
    full: z.boolean().optional(),
    /** 利用者が実行したクエリとして記録するか。 */
    record: z.boolean().optional(),
  }),
  count: z.object({
    connection: name,
    table: column,
    schema: column.nullable(),
  }),
  named: z.object({ connection: name }),
  point: z.object({ connection: name, sql: z.string().nullable() }),
  save: z.object({ connection: z.unknown(), previous: name.nullable() }),
};

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  throw new RequestError(400, "invalid", "依頼の形が違います");
}
