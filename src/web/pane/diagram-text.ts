import { isSameTable, type Schema, type Table } from "../../messages.js";

/** 1 つのテーブルに示す列の数。 */
const MAX_COLUMNS = 20;

/** 引用符の中で、mermaid の記号として読まれる文字を置き換える。 */
const quote = (text: string) =>
  `"${text.replace(/[#&;"<>\\`\n\r%{}]/g, (character) => `#${character.charCodeAt(0)};`)}"`;
/** 型と列の名前は引用符で囲めない。使えない文字を _ にする。 */
const word = (text: string) =>
  text.replace(/[^\p{L}\p{N}_]+/gu, "_").replace(/^(?=[\p{N}_])/u, "c") || "c";

/** つながりのあるテーブル。 */
export function neighbors({ tables }: Schema, center: Table): Table[] {
  return tables.filter(
    (table) =>
      table === center ||
      center.foreignKeys.some(({ schema, table: name }) =>
        isSameTable(table, schema, name),
      ) ||
      table.foreignKeys.some(({ schema, table: name }) =>
        isSameTable(center, schema, name),
      ),
  );
}

/** mermaid の ER 図の文。テーブルは t0、t1 と番号で呼び、名前は見出しにする。 */
export function diagramText(tables: Table[]): string {
  const lines = ["erDiagram"];
  tables.forEach((table, index) => {
    const title = table.schema ? `${table.schema}.${table.name}` : table.name;
    const foreign = new Set(
      table.foreignKeys.flatMap(({ columns }) => columns),
    );
    lines.push(`  t${index}[${quote(title)}] {`);
    for (const { name, type, primaryKey } of table.columns.slice(
      0,
      MAX_COLUMNS,
    )) {
      const keys = [
        ...(primaryKey > 0 ? ["PK"] : []),
        ...(foreign.has(name) ? ["FK"] : []),
      ];
      lines.push(`    ${word(type || "any")} ${word(name)} ${keys.join(", ")}`);
    }
    const rest = table.columns.length - MAX_COLUMNS;
    if (rest > 0) lines.push(`    and ${word(`${rest} more`)}`);
    lines.push("  }");
  });
  tables.forEach((table, index) => {
    for (const { schema, table: name, columns } of table.foreignKeys) {
      const to = tables.findIndex((other) => isSameTable(other, schema, name));
      if (to >= 0)
        lines.push(`  t${to} ||--o{ t${index} : ${quote(columns.join(", "))}`);
    }
  });
  return lines.join("\n");
}
