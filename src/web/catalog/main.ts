import { type ThemeName, themeCss } from "@yuske-nakajima/tako-plugin-kit";
import "../grid.css";
import "../pane/style.css";
import "../pane/panels.css";
import "../pane/tables.css";
import "../pane/form.css";
import "./catalog.css";
import { button, element } from "../dom.js";
import { SAMPLES } from "./samples.js";

const root = document.documentElement;
const setTheme = (theme: ThemeName) => {
  root.dataset.takoTheme = theme;
  root.dataset.theme = theme;
};

document.head.append(element("style", {}, themeCss()));
setTheme("light");
document.body.append(
  element(
    "div",
    { className: "group" },
    button("Light", () => setTheme("light")),
    button("Dark", () => setTheme("dark")),
  ),
  ...SAMPLES.map(({ name, create }) =>
    element(
      "section",
      { className: "sample" },
      element("h2", {}, name),
      create(),
    ),
  ),
);
