import { constants } from "node:buffer";
import type { Duplex } from "node:stream";
import { tooLarge } from "./driver.js";

const LIMITS = {
  /** pg は、受け取った値を 1 つの文字列にする。これより長いと、受けられない例外でプロセスが落ちる。 */
  message: constants.MAX_STRING_LENGTH,
  /** 1 つの文への返事の合計。すべてメモリーに集めるため。 */
  response: constants.MAX_STRING_LENGTH * 2,
};

const HEADER = 5;
const READY = "Z".charCodeAt(0);

/**
 * サーバーから届くメッセージの長さを見張り、長すぎれば、中身を集める前に接続を切る。
 * メッセージは、種類の 1 バイトと、自分を含む 4 バイトの長さで始まる。
 */
export function limitSize(stream: Duplex, limits = LIMITS): void {
  const header = Buffer.alloc(HEADER);
  let filled = 0;
  let rest = 0;
  let total = 0;
  stream.on("data", (chunk: Buffer) => {
    let at = 0;
    while (at < chunk.length) {
      if (rest > 0) {
        const length = Math.min(rest, chunk.length - at);
        rest -= length;
        at += length;
        continue;
      }
      const length = chunk.copy(header, filled, at, at + HEADER - filled);
      filled += length;
      at += length;
      if (filled < HEADER) return;
      filled = 0;
      rest = header.readUInt32BE(1) - 4;
      total = header[0] === READY ? 0 : total + rest;
      if (rest > limits.message || total > limits.response) {
        stream.destroy(tooLarge());
        return;
      }
    }
  });
}
