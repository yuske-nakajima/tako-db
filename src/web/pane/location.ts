/** 画面の見せ方。 */
export type Tab = "data" | "structure" | "diagram" | "query";

/** tako の URL に書く、画面の場所。SQL は、値を含みうるので書かない。 */
export interface Location {
  connection: string | null;
  tab: Tab;
  schema: string | null;
  table: string | null;
}

const TABS: readonly string[] = ["data", "structure", "diagram", "query"];

export function writeLocation(location: Location): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(location))
    if (value !== null) query.set(name, value);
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
  };
}
