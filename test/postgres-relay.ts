import { createServer, connect as openSocket, type Socket } from "node:net";

/** PostgreSQL との間に入り、送った文を記録し、通信を遅らせたり止めたりする。 */
export interface Relay {
  port: number;
  /** 「何本目の接続か: 送った文」と「何本目の接続か: 切断」。 */
  events: string[];
  stop: () => void;
}

export interface RelayOptions {
  /** この文を送ったあと、サーバーからの返事を届けない。 */
  silentAfter?: string;
  /** 返事を届けなくしたあとに、代わりに送って接続を切る。 */
  lastWords?: Buffer;
  /** 2 本目の接続をつなぐまでの時間。 */
  secondDelay?: number;
}

/** 前置きの長さを使い、1 文字の種類と本文に分ける。 */
function* messages(data: Buffer): Generator<[string, Buffer]> {
  for (let at = 0; at + 5 <= data.length; ) {
    yield [String.fromCharCode(data[at] ?? 0), data.subarray(at + 5)];
    at += data.readInt32BE(at + 1) + 1;
  }
}

export async function startRelay(
  target: number,
  { silentAfter, lastWords, secondDelay = 0 }: RelayOptions = {},
): Promise<Relay> {
  const events: string[] = [];
  const sockets: Socket[] = [];
  let count = 0;
  const server = createServer((client) => {
    const id = ++count;
    let isStarted = false;
    let isSilent = false;
    client.pause();
    const begin = () => {
      const upstream = openSocket(target, "127.0.0.1");
      sockets.push(client, upstream);
      for (const socket of [client, upstream]) socket.on("error", () => {});
      client.on("data", (data: Buffer) => {
        // 最初のメッセージだけは、種類の文字がない
        for (const [kind, body] of isStarted ? messages(data) : []) {
          if (kind === "X") events.push(`${id}: 切断`);
          if (kind !== "P") continue;
          // 名前のない準備済みの文。先頭の 0 のあとが SQL
          const sql = body.subarray(1, body.indexOf(0, 1)).toString();
          events.push(`${id}: ${sql}`);
          if (sql !== silentAfter) continue;
          isSilent = true;
          if (lastWords) client.end(lastWords);
        }
        isStarted = true;
        upstream.write(data);
      });
      upstream.on("data", (data) => {
        if (!isSilent) client.write(data);
      });
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => {
        if (!isSilent) client.destroy();
      });
      client.resume();
    };
    setTimeout(begin, id === 2 ? secondDelay : 0);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("ポートを決められません");
  return {
    port: address.port,
    events,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      server.close();
    },
  };
}
