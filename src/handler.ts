import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Api, type ApiParts } from "./api.js";
import { RequestError } from "./api-inputs.js";
import { ConnectionError } from "./connections.js";
import { DbError } from "./drivers/driver.js";
import type { WebFiles } from "./package-info.js";

/** tako の画面だけに、枠に入れることを許す。 */
const FRAME_ANCESTORS = "frame-ancestors http://127.0.0.1:* http://localhost:*";
const MAX_BODY = 2_000_000;

const integrity = (content: string) =>
  `'sha256-${createHash("sha256").update(content).digest("base64")}'`;

/** ビルドで埋め込んだスクリプトと mermaid だけを動かす。外へは何も送らせない。 */
function contentPolicy({ pane }: WebFiles): string {
  const scripts = [
    ...pane.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi),
  ].flatMap(([, script]) => (script ? [integrity(script)] : []));
  return [
    "default-src 'none'",
    `script-src 'self' ${scripts.join(" ")}`,
    "style-src 'unsafe-inline'",
    "img-src data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    FRAME_ANCESTORS,
  ].join("; ");
}

/**
 * ダウンロードを始めるだけのページ。
 * tako の枠から始まった移動は、新しいタブでもダウンロードにならないので、このページから始める。
 */
const exportPage = (ticket: string) =>
  `<!doctype html><title>CSV</title><meta http-equiv="refresh" content="0;url=/file/${ticket}"><p>CSV</p>`;

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RequestError(413, "invalid", "長すぎます");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "invalid", "JSON を読めません");
  }
}

/** 画面が返事を待つのをやめたら、クエリを止める。 */
function closed(response: ServerResponse): AbortSignal {
  const abort = new AbortController();
  if (response.destroyed) abort.abort();
  response.on("close", () => abort.abort());
  return abort.signal;
}

function toFailure(error: unknown): [number, string, string] {
  if (error instanceof RequestError)
    return [error.status, error.code, error.message];
  if (error instanceof ConnectionError || error instanceof DbError)
    return [422, error.code, error.message];
  // 中身には、接続の情報が入りうる
  console.error("依頼に失敗しました", (error as Error).name);
  return [500, "failed", "失敗しました"];
}

export function createHandler({
  web,
  ...parts
}: ApiParts & { web: WebFiles }): (
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void> {
  const policy = contentPolicy(web);
  const api = new Api(parts);

  const route = async (request: IncomingMessage, response: ServerResponse) => {
    const { host, origin } = request.headers;
    // DNS rebinding で、別のサイトから読まれないようにする
    if (!host || !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(host))
      throw new RequestError(403, "forbidden", "Host が違います");
    const site = request.headers["sec-fetch-site"];
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    response.setHeader("x-content-type-options", "nosniff");
    response.setHeader("referrer-policy", "no-referrer");
    response.setHeader("cache-control", "no-store");
    const send = (type: string, body: string | Buffer) =>
      response
        .writeHead(200, { "content-type": `${type}; charset=utf-8` })
        .end(body);

    const [, area, action = ""] = pathname.split("/");
    if (area === "api") {
      if (request.method !== "POST")
        throw new RequestError(405, "invalid", "この方法では受け付けません");
      if (origin !== `http://${host}`)
        throw new RequestError(403, "forbidden", "Origin が違います");
      const signal = closed(response);
      const body = await readBody(request);
      send(
        "application/json",
        JSON.stringify(await api.handle(action, body, signal)),
      );
      return;
    }
    if (request.method !== "GET")
      throw new RequestError(405, "invalid", "この方法では受け付けません");
    if (pathname === "/pane") {
      response.setHeader("content-security-policy", policy);
      send("text/html", web.pane);
      return;
    }
    if (site !== undefined && site !== "same-origin")
      throw new RequestError(403, "forbidden", "ほかのサイトからは読めません");
    if (pathname === "/mermaid.min.js") {
      send("text/javascript", web.mermaid);
      return;
    }
    if (area === "export" && /^[\w-]+$/.test(action)) {
      response.setHeader("content-security-policy", "default-src 'none'");
      send("text/html", exportPage(action));
      return;
    }
    if (area === "file") {
      const { csv, name } = await api.exportCsv(action, closed(response));
      response.setHeader(
        "content-disposition",
        `attachment; filename="${name}"`,
      );
      send("text/csv", csv);
      return;
    }
    throw new RequestError(404, "not-found", "見つかりません");
  };

  return async (request, response) => {
    try {
      await route(request, response);
    } catch (error) {
      if (response.headersSent || response.destroyed) {
        response.destroy();
        return;
      }
      const [status, code, message] = toFailure(error);
      // 新しいタブに、そのまま出る
      if (request.url?.startsWith("/file/")) {
        response
          .writeHead(status, { "content-type": "text/plain; charset=utf-8" })
          .end(message);
        return;
      }
      response
        .writeHead(status, {
          "content-type": "application/json; charset=utf-8",
        })
        .end(JSON.stringify({ code, message }));
    }
  };
}
