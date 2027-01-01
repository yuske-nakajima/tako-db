export type Dialect = "sqlite" | "postgresql";

interface Token {
  start: number;
  end: number;
  /** 空白、コメント、; のどれか。 */
  isBlank: boolean;
}

/** 引用符の中、コメント、単語、それ以外の 1 文字。PostgreSQL の /* は入れ子になるので、ここでは読まない。 */
const PATTERNS: Record<Dialect, RegExp> = {
  sqlite:
    /'[^']*(?:''[^']*)*'|"[^"]*(?:""[^"]*)*"|`[^`]*`|\[[^\]]*\]|(?<blank>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[\s;]+)|[\w$\u0080-\uFFFF]+|[\s\S]/y,
  // E で始まる文字列だけが、\' を文字列の終わりと見ない
  postgresql:
    /[eE]'[^'\\]*(?:(?:''|\\[\s\S])[^'\\]*)*'|'[^']*(?:''[^']*)*'|"[^"]*(?:""[^"]*)*"|(\$(?:[A-Za-z_\u0080-\uFFFF][\w\u0080-\uFFFF]*)?\$)[\s\S]*?\1|(?<blank>--[^\n\r]*|[\s;]+)|[\w\u0080-\uFFFF][\w$\u0080-\uFFFF]*|[\s\S]/y,
};

/** 入れ子になる /* の終わり。閉じていなければ、文の終わり。 */
function endOfNested(sql: string, start: number): number {
  const mark = /\/\*|\*\//g;
  mark.lastIndex = start;
  let depth = 0;
  for (let found = mark.exec(sql); found; found = mark.exec(sql)) {
    depth += found[0] === "/*" ? 1 : -1;
    if (depth === 0) return mark.lastIndex;
  }
  return sql.length;
}

function* tokens(sql: string, dialect: Dialect): Generator<Token> {
  const pattern = new RegExp(PATTERNS[dialect]);
  let start = 0;
  while (start < sql.length) {
    const isNested = dialect === "postgresql" && sql.startsWith("/*", start);
    pattern.lastIndex = start;
    const found = isNested ? null : pattern.exec(sql);
    const end = found ? pattern.lastIndex : endOfNested(sql, start);
    yield {
      start,
      end,
      isBlank: isNested || found?.groups?.blank !== undefined,
    };
    start = end;
  }
}

/** 末尾の ; とコメントを外す。引用符の中の同じ文字は残す。 */
export function trimEnd(sql: string, dialect: Dialect): string {
  let last = 0;
  for (const { end, isBlank } of tokens(sql, dialect)) if (!isBlank) last = end;
  return sql.slice(0, last);
}

/** 先頭の空白とコメントを外す。 */
export function trimStart(sql: string, dialect: Dialect): string {
  for (const { start, isBlank } of tokens(sql, dialect))
    if (!isBlank) return sql.slice(start);
  return "";
}
