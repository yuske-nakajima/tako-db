import {
  listenTakoInit,
  listenTakoLocation,
} from "@yuske-nakajima/tako-plugin-kit";
import { isJapanese } from "../language.js";
import { App } from "./app.js";
import { readLocation } from "./location.js";
import { listenPoint } from "./point.js";

/** 最初の知らせを待つ時間。この仕組みのない版の tako は答えない。 */
const ANSWER_MS = 1000;

document.documentElement.lang = isJapanese ? "ja" : "en";
const app = new App();
let isStarted = false;
let first: string | null = null;

listenTakoInit(({ theme }) => {
  document.documentElement.dataset.theme = theme;
});
const located = new Promise<void>((resolve) => {
  listenTakoLocation((text) => {
    if (isStarted) void app.open(readLocation(text), true);
    first = text;
    resolve();
  });
  setTimeout(resolve, window.parent === window ? 0 : ANSWER_MS);
});

const ready = located
  .then(() => {
    isStarted = true;
    return app.start(readLocation(first));
  })
  .catch((error) => app.fail(error));
listenPoint(app, ready);
