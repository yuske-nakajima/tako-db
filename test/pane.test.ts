import { afterEach, expect, it, vi } from "vitest";
import { RowLoader } from "../src/web/pane/loader.js";
import { PointQueue } from "../src/web/pane/point-queue.js";
import { usualSsl } from "../src/web/pane/ssl.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("並べ替えを読んでいる間は、前の並びの行を使わせない", async () => {
  const waiting: ((response: Response) => void)[] = [];
  vi.stubGlobal(
    "fetch",
    () => new Promise((resolve) => waiting.push(resolve as never)),
  );
  const onEnd = vi.fn();
  const loader = new RowLoader({
    onStart: () => {},
    onPage: () => {},
    onFail: () => {},
    onEnd,
  });
  const page = { columns: [{ name: "id", type: "" }], rows: [[1]], more: true };
  const started = loader.start({
    connection: "shop",
    source: { schema: null, table: "orders" },
    key: ["id"],
    record: false,
  });
  waiting.shift()?.(Response.json(page));
  await started;
  const at = loader.plainAt;
  expect(at).toBeGreaterThan(0);

  loader.sort({ column: 0, descending: true });
  expect(loader.plainAt).toBe(0);
  waiting.shift()?.(Response.json({ message: "a" }, { status: 400 }));
  await vi.waitFor(() => expect(onEnd).toHaveBeenCalledTimes(2));
  // 読めなければ、前の行を示したまま
  expect(loader.plainAt).toBe(at);
});

it("マシンの外に出る接続は、暗号化を初めの値にする", () => {
  for (const host of ["localhost", "127.0.0.1", "::1", "/tmp", ""])
    expect(usualSsl(host)).toBe("disable");
  for (const host of ["db.example", "localhost.example", "10.0.0.1"])
    expect(usualSsl(host)).toBe("require");
});

function createQueue() {
  const running: { place: string; isLate: () => boolean; end: () => void }[] =
    [];
  const stop = vi.fn();
  const queue = new PointQueue(Promise.resolve(), {
    run: ({ target }, isLate) =>
      new Promise<boolean>((resolve) => {
        running.push({ place: target, isLate, end: () => resolve(true) });
      }),
    stop,
    fail: () => {},
  });
  const add = (kind: "navigate" | "highlight", target: object) =>
    queue.add({
      kind,
      target: JSON.stringify(target),
      style: "pulse",
    } as never);
  return { add, running, stop };
}

it("指し示しは、tako が待つのをやめる前に答える", async () => {
  vi.useFakeTimers();
  const { add, running, stop } = createQueue();
  const place = { connection: "shop", sql: "SELECT 1" };
  const moved = add("navigate", { ...place, row: 1 });
  await vi.advanceTimersByTimeAsync(5900);
  // 開いた場所で読み続け、次の手順で光らせる
  await expect(moved).resolves.toBe(true);
  const lit = add("highlight", { ...place, row: 2 });
  await vi.advanceTimersByTimeAsync(5900);
  await expect(lit).resolves.toBe(false);
  expect(stop).not.toHaveBeenCalled();
  running[0]?.end();
  await vi.advanceTimersByTimeAsync(0);
  // 答えたあとの依頼では、もう光らせない
  expect(running).toHaveLength(1);

  const again = add("highlight", { ...place, row: 2 });
  await vi.advanceTimersByTimeAsync(0);
  running[1]?.end();
  await expect(again).resolves.toBe(true);
});

it("別の場所を指されたら、前の場所の読み込みを止める", async () => {
  const { add, running, stop } = createQueue();
  void add("navigate", { connection: "shop", table: "a" });
  await vi.waitFor(() => expect(running).toHaveLength(1));
  const other = add("navigate", { connection: "shop", table: "b" });
  expect(stop).toHaveBeenCalledOnce();
  running[0]?.end();
  await vi.waitFor(() => expect(running).toHaveLength(2));
  running[1]?.end();
  await expect(other).resolves.toBe(true);
  void add("navigate", { connection: "shop", table: "c" });
  expect(stop).toHaveBeenCalledOnce();
});
