import { fork } from "node:child_process";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Rows, Schema, Written } from "../messages.js";
import {
  DbError,
  DEFAULT_TIMEOUT,
  type Driver,
  notRead,
  type RunOptions,
  SHORT_LENGTH,
  stopped,
  tooMany,
} from "./driver.js";
import type { Answer, Job, Ready, Task } from "./sqlite-process.js";
import { buildStatement, rename } from "./statement.js";

const PROGRAM = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts")
      ? "./sqlite-process.ts"
      : "./sqlite-process.js",
    import.meta.url,
  ),
);

const cannotOpen = () =>
  new DbError("connect", "Could not open the SQLite file.");

function toError(
  { error, message }: Extract<Answer, { error: unknown }>,
  file: string,
): DbError {
  if (error === "connect") return cannotOpen();
  if (error === "not-read") return notRead();
  if (error === "statements") return tooMany();
  return new DbError("query", message.replaceAll(file, "(file)"));
}

async function run<T>(
  file: string,
  task: Task,
  { signal, timeout = DEFAULT_TIMEOUT }: RunOptions = {},
): Promise<T> {
  // 書き込みで開くと、ないファイルを作ってしまう
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) throw cannotOpen();
  if (signal?.aborted) throw stopped(signal);
  return new Promise<T>((resolve, reject) => {
    const child = fork(PROGRAM, {
      // Node.js 22 では、node:sqlite を読むだけで警告が出る
      execArgv: ["--disable-warning=ExperimentalWarning"],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    let isSettled = false;
    let isCommitting = false;
    const settle = (action: () => void) => {
      isSettled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      action();
    };
    const stop = () => {
      const error = stopped(signal);
      settle(() => {
        if (task.kind === "write")
          // ロックが外れるのを待ってから取り消す
          child.once("exit", () =>
            run(file, { kind: "recover" }).then(
              () => reject(error),
              () => reject(error),
            ),
          );
        else reject(error);
      });
      child.kill("SIGKILL");
    };
    const timer = setTimeout(stop, timeout);
    signal?.addEventListener("abort", stop, { once: true });
    child.on("message", (answer: Answer | Ready) => {
      if (isSettled) return;
      if ("isReady" in answer) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        isCommitting = true;
        child.send("commit", (error) => {
          if (error) fail();
        });
        return;
      }
      settle(() => {
        if ("value" in answer) resolve(answer.value as T);
        else reject(toError(answer, file));
      });
    });
    const fail = () => {
      if (isSettled) return;
      settle(() =>
        reject(
          new DbError(
            "query",
            isCommitting
              ? "SQLite stopped while committing. Read the data to see whether it changed."
              : "SQLite stopped unexpectedly.",
          ),
        ),
      );
    };
    child.once("error", fail);
    child.once("exit", fail);
    child.send({ file, task } satisfies Job, (error) => {
      if (error) fail();
    });
  });
}

export function createSqlite(file: string): Driver {
  return {
    readSchema: (options) => run<Schema>(file, { kind: "schema" }, options),
    read: async (
      source,
      view,
      { offset, limit, maxLength = SHORT_LENGTH, ...options },
    ) => {
      const { names, ...statement } = buildStatement(
        source,
        view,
        () => "?",
        "LIKE",
      );
      const rows = await run<Rows>(
        file,
        {
          kind: "read",
          ...statement,
          offset,
          limit,
          maxLength,
        },
        options,
      );
      return rename(rows, names);
    },
    write: (sql, options) =>
      run<Written>(file, { kind: "write", sql }, options),
  };
}
