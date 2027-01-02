/** サーバーと画面と MCP で受け渡す値の形。 */

export type Kind = "sqlite" | "postgresql";

/**
 * 結果の 1 つの値。長い文字とバイナリーは、先頭だけを持つ。
 * 数は、JavaScript で正確に表せなければ文字にする。
 */
export type Cell =
  | null
  | string
  | number
  | boolean
  | { text: string; length: number }
  | { hex: string; bytes: number };

export interface ResultColumn {
  name: string;
  /** データベースが示す型。式の結果などで、わからなければ空。 */
  type: string;
}

export interface Rows {
  columns: ResultColumn[];
  rows: Cell[][];
  /** 続きがあるか。 */
  more: boolean;
  /** EXPLAIN や PRAGMA の結果で、並べ替えと絞り込みができない。できるなら省く。 */
  isFixed?: boolean;
}

export interface Written {
  /** 影響した行数。行を変えない文なら 0。データベースが返さなければ null。 */
  affected: number | null;
  /** トリガーや外部キーの指定で、連動して変わった行数。なければ省く。 */
  related?: number;
}

export interface Column {
  name: string;
  type: string;
  nullable: boolean;
  /** 主キーの中の順番。主キーでなければ 0。 */
  primaryKey: number;
  default: string | null;
}

export interface Index {
  name: string;
  columns: string[];
  unique: boolean;
}

export interface ForeignKey {
  columns: string[];
  /** 参照先。 */
  schema: string | null;
  table: string;
  references: string[];
}

export interface Table {
  /** スキーマのないデータベースでは null。 */
  schema: string | null;
  name: string;
  kind: "table" | "view";
  columns: Column[];
  indexes: Index[];
  foreignKeys: ForeignKey[];
}

export interface Schema {
  tables: Table[];
}

/** 読むもの。テーブルか、利用者の SQL。 */
export type Source = { table: string; schema: string | null } | { sql: string };

export interface View {
  /** 並べ替える列の番号。0 から数える。 */
  sort?: { column: number; descending: boolean };
  /** 行を 1 つに決める列。分けて読んでも、行が重ならず抜けないように並べる。 */
  key?: string[];
  /** 列の番号と、その列に含まれる文字。 */
  filters?: { column: number; text: string }[];
  /** 列の名前。同じ名前の列があるので、絞り込む列は番号で選ぶ。 */
  columns?: string[];
}

/** 画面に見せる接続。パスワードは持たない。 */
export type ConnectionInfo = {
  name: string;
  /** 書き込みのツールを許しているか。 */
  writable: boolean;
} & (
  | { kind: "sqlite"; file: string }
  | {
      kind: "postgresql";
      host: string;
      port: number;
      database: string;
      user: string;
      ssl: Ssl;
      hasPassword: boolean;
    }
);

/** `require` は暗号化だけ、`verify` は証明書も確かめる。 */
export type Ssl = "disable" | "require" | "verify";

export interface HistoryEntry {
  connection: string;
  sql: string;
  /** UNIX 時間のミリ秒。 */
  at: number;
  by: "user" | "claude";
  /** 成功なら null。 */
  error: string | null;
}

export const isSameTable = (
  one: { schema: string | null; name: string },
  schema: string | null,
  name: string,
) => one.schema === schema && one.name === name;
