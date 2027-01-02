import type { Table } from "../../messages.js";
import type { Place } from "./reference.js";
import { ResultPanel } from "./result.js";
import { NO_SELECTION, type Selection } from "./selection.js";
import { tableSource } from "./source.js";

const idOf = (
  connection: string,
  { schema, name }: Pick<Table, "schema" | "name">,
) => JSON.stringify([connection, schema, name]);

/** テーブルの行を示す。同じテーブルを開き直したら、読んである行を見せる。 */
export class DataPanel extends ResultPanel {
  #shown: string | null = null;

  async open(connection: string, table: Table): Promise<boolean> {
    const id = idOf(connection, table);
    if (id === this.#shown) {
      // 外している間に、表のスクロールの位置が戻っている
      this.grid.draw();
      return true;
    }
    this.#shown = id;
    const isRead = await this.show(tableSource(connection, table));
    if (!isRead && this.#shown === id) this.#shown = null;
    return isRead;
  }

  /** そのテーブルに当てている、並べ替えと絞り込み。 */
  arrangementOf(place: Place): Selection {
    return "table" in place &&
      this.#shown ===
        idOf(place.connection, { schema: place.schema, name: place.table })
      ? { ...this.selection, value: null }
      : NO_SELECTION;
  }

  /** lastAt より前に読んだ行を、次に開くときに読み直す。 */
  forget(lastAt: number): void {
    if (!this.isFresh(lastAt)) this.#shown = null;
  }

  override clear(): void {
    this.#shown = null;
    super.clear();
  }
}
