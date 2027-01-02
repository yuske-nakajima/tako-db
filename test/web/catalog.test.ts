// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { SAMPLES } from "../../src/web/catalog/samples.js";

const WEB = path.join(import.meta.dirname, "../../src/web");

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
    },
  );
});

describe("部品の見本", () => {
  it.each(SAMPLES)("$name を描ける", ({ create }) => {
    expect(create().childElementCount).toBeGreaterThan(0);
  });
});

describe("見た目の決まり", () => {
  it("角を丸めるのは、ボタンだけにする", () => {
    const files = [
      "grid.css",
      ...readdirSync(path.join(WEB, "pane"))
        .filter((name) => name.endsWith(".css"))
        .map((name) => `pane/${name}`),
    ];
    const rounded = files
      .flatMap(
        (name) =>
          readFileSync(path.join(WEB, name), "utf8").match(
            /[^{}]+\{[^{}]*border-radius[^{}]*\}/g,
          ) ?? [],
      )
      .filter((rule) => !/border-radius: 0;/.test(rule));
    expect(rounded).toHaveLength(1);
    expect(rounded[0]).toMatch(/^\s*button \{/);
    expect(rounded[0]).toContain("var(--tako-radius-button)");
  });
});
