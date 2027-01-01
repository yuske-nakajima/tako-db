import { ENGLISH } from "./english.js";
import { JAPANESE } from "./japanese.js";

export const isJapanese = /^ja\b/i.test(navigator.language);

/** ブラウザーの言語に合わせた文言。 */
export const messages = isJapanese ? JAPANESE : ENGLISH;
