/** 画面の見せ方。 */
export type Tab = "data" | "structure" | "diagram" | "query";

/** tako の URL に書く、画面の場所。SQL は、値を含みうるので書かない。 */
export interface Location {
  connection: string | null;
  tab: Tab;
  schema: string | null;
  table: string | null;
  /** 利用者ではなく、Claude が指した場所か。 */
  pointed: boolean;
}

export const NOWHERE: Location = {
  connection: null,
  tab: "data",
  schema: null,
  table: null,
  pointed: false,
};

const TABS: readonly string[] = ["data", "structure", "diagram", "query"];

export function writeLocation(location: Location): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(location))
    if (value !== null && value !== false) query.set(name, String(value));
  return query.toString();
}

/** ほかのサイトも URL を開かせられるので、形の違うものは捨てる。 */
export function readLocation(text: string | null): Location {
  const query = new URLSearchParams(text ?? "");
  const tab = query.get("tab") ?? "";
  return {
    connection: query.get("connection"),
    tab: TABS.includes(tab) ? (tab as Tab) : "data",
    schema: query.get("schema"),
    table: query.get("table"),
    pointed: query.get("pointed") === "true",
  };
}

/** 今の場所から移る。接続がなければ、初めの接続にする。 */
export function moveLocation(
  current: Location,
  change: Partial<Location>,
  names: string[],
): Location {
  const wanted = { ...current, ...change };
  const isSame =
    wanted.connection === current.connection &&
    wanted.schema === current.schema &&
    wanted.table === current.table;
  // 利用者が開いている場所を Claude が指しても、利用者が選んだままにする
  if (isSame && !current.pointed) wanted.pointed = false;
  if (wanted.connection && names.includes(wanted.connection)) return wanted;
  return {
    ...wanted,
    connection: names[0] ?? null,
    schema: null,
    table: null,
    pointed: false,
  };
}
