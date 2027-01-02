import type { TakoPointRequest } from "@yuske-nakajima/tako-plugin-kit";
import { parseTarget } from "../../target.js";

/** 1 つの依頼に答えるまでの時間。tako は 6 秒しか待たず、過ぎるとプラグインの故障とみなす。 */
const LIMIT_MS = 5000;

interface PointEvents {
  /** isLate が true を返したら、tako はもう答えを受け取らない。 */
  run: (request: TakoPointRequest, isLate: () => boolean) => Promise<boolean>;
  /** 前の場所の読み込みを止める。 */
  stop: () => void;
  fail: (error: unknown) => void;
}

/** 行と列を除いた、読み込む場所。 */
function sourceOf(text: string): string {
  const { row: _, column: __, ...source } = parseTarget(text) ?? {};
  return JSON.stringify(source);
}

/** Claude の指し示しを、前の依頼が終わってから 1 つずつ行う。 */
export class PointQueue {
  #last: Promise<unknown>;
  /** 行っている依頼の場所。なければ null。 */
  #source: string | null = null;
  #turn = 0;

  constructor(
    ready: Promise<unknown>,
    private readonly events: PointEvents,
  ) {
    this.#last = ready;
  }

  add(request: TakoPointRequest): Promise<boolean> {
    const turn = ++this.#turn;
    const source = sourceOf(request.target);
    if (this.#source !== null && this.#source !== source) this.events.stop();
    this.#source = source;
    const isHighlight = request.kind === "highlight";
    let isLate = false;
    const next = this.#last.then(
      () => !(isLate && isHighlight) && this.events.run(request, () => isLate),
    );
    this.#last = next.catch(this.events.fail).finally(() => {
      if (turn === this.#turn) this.#source = null;
    });
    let timer: ReturnType<typeof setTimeout>;
    const limit = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        isLate = true;
        // 移る依頼では読み続け、続く光らせる依頼で待つ
        resolve(!isHighlight);
      }, LIMIT_MS);
    });
    return Promise.race([next, limit]).finally(() => clearTimeout(timer));
  }
}
