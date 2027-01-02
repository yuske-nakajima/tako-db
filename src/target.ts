import { z } from "zod";

const name = z.string().min(1).max(1000);
const place = {
  connection: name,
  column: name.optional(),
  /** 1 から数える行の番号。 */
  row: z.number().int().min(1).max(1_000_000).optional(),
};
const target = z.union([
  z.strictObject({ ...place, table: name, schema: name.optional() }),
  z.strictObject({ ...place, sql: z.string().min(1) }),
]);

/** Claude が指し示す場所。書き方は skills/db/SKILL.md にある。 */
export type Target = z.infer<typeof target>;

/** @returns JSON でないか、形が違えば null */
export function parseTarget(text: string): Target | null {
  try {
    return target.parse(JSON.parse(text));
  } catch {
    return null;
  }
}
