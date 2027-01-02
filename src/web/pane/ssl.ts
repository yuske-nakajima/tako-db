import type { Ssl } from "../../messages.js";

/** 通信がこのマシンの外に出ないホスト。 */
const isLocal = (host: string) =>
  /^(?:localhost|127\.[\d.]+|::1|\/.*|)$/i.test(host.trim());

/** 利用者が選ばないときの設定。離れたホストには、そのままの文字でパスワードと行を送らない。 */
export const usualSsl = (host: string): Ssl =>
  isLocal(host) ? "disable" : "require";
