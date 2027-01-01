import { createServer } from "node:http";
import { createPluginRuntime } from "@yuske-nakajima/tako-plugin-kit/runtime";
import { Connections } from "./connections.js";
import { dataDirectory } from "./data-directory.js";
import { createHandler } from "./handler.js";
import { History } from "./history.js";
import { readWebFiles, VERSION } from "./package-info.js";

/** 右のペインの画面と、データベースの中身を返すサーバーを動かす。 */
export async function startServer(): Promise<void> {
  const runtime = createPluginRuntime({ version: VERSION });
  const directory = dataDirectory();
  const handle = createHandler({
    web: await readWebFiles(),
    connections: new Connections(directory),
    history: new History(directory),
  });
  const server = createServer((request, response) => {
    if (!runtime.handleHealth(request, response))
      void handle(request, response);
  });
  await runtime.listen(server);
}
