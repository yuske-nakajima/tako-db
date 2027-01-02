import { afterEach, expect, it, vi } from "vitest";
import { RowLoader } from "../src/web/pane/loader.js";
import { usualSsl } from "../src/web/pane/ssl.js";

afterEach(() => vi.unstubAllGlobals());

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
