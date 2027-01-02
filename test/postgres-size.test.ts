import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { limitSize } from "../src/drivers/postgres-size.js";

const LIMITS = { message: 100, response: 250 };

/** 種類の 1 文字と、自分を含む 4 バイトの長さで始まる。 */
function message(type: string, length: number): Buffer {
  const bytes = Buffer.alloc(length + 5);
  bytes.write(type, "latin1");
  bytes.writeUInt32BE(length + 4, 1);
  return bytes;
}

async function send(...chunks: Buffer[]) {
  const stream = new PassThrough();
  const onError = vi.fn();
  stream.on("error", onError);
  limitSize(stream, LIMITS);
  for (const chunk of chunks) stream.write(chunk);
  await new Promise((resolve) => setImmediate(resolve));
  return onError;
}

const split = (bytes: Buffer, size: number) =>
  Array.from({ length: Math.ceil(bytes.length / size) }, (_, index) =>
    bytes.subarray(index * size, (index + 1) * size),
  );

it("長すぎるメッセージは、中身が届く前に断る", async () => {
  const header = message("D", 101).subarray(0, 5);
  expect(await send(message("T", 100), header)).toHaveBeenCalledWith(
    expect.objectContaining({ code: "too-large" }),
  );
  expect(await send(...split(header, 1))).toHaveBeenCalledOnce();
});

it("1 つの文への返事の合計を数え、文が終わるたびに数え直す", async () => {
  const rows = [message("D", 100), message("D", 100)];
  const done = message("Z", 1);
  const whole = Buffer.concat([...rows, done, ...rows, done]);
  for (const size of [1, 3, 7, 1000])
    expect(await send(...split(whole, size))).not.toHaveBeenCalled();
  expect(await send(...rows, message("D", 100))).toHaveBeenCalledOnce();
});
