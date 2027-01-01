import type { ConnectionInfo } from "../../messages.js";
import { button, element } from "../dom.js";
import { messages } from "../language.js";
import { reasonOf, request } from "./request.js";

type Values = Record<string, string>;

function field(
  label: string,
  input: HTMLInputElement | HTMLSelectElement,
  name: string,
  className = "",
): HTMLElement {
  input.name = name;
  return element("label", { className }, element("span", {}, label), input);
}

function text(value = "", type = "text"): HTMLInputElement {
  const input = element("input");
  input.type = type;
  input.value = value;
  input.autocomplete = "off";
  input.spellcheck = false;
  return input;
}

function choice(options: [string, string][], value: string): HTMLSelectElement {
  const select = element("select");
  for (const [key, label] of options) select.append(new Option(label, key));
  select.value = value;
  return select;
}

function toConnection(values: Values, writable: boolean): object {
  const common = { kind: values.kind, name: values.name, writable };
  if (values.kind === "sqlite") return { ...common, file: values.file?.trim() };
  return {
    ...common,
    host: values.host,
    port: Number(values.port),
    database: values.database,
    user: values.user,
    ssl: values.ssl,
    // 省くと、サーバーが覚えているものを使う
    ...(values.password ? { password: values.password } : {}),
  };
}

/** 通信がこのマシンの外に出ないホスト。 */
const isLocal = (host: string) =>
  /^(?:localhost|127\.[\d.]+|::1|\/.*|)$/i.test(host.trim());

/**
 * 接続を足すか編集する。
 * @returns 保存した接続の名前。外したら null、やめたら undefined
 */
export function editConnection(
  current: ConnectionInfo | null,
): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    const old = current?.kind === "postgresql" ? current : null;
    const kind = choice(
      [
        ["sqlite", "SQLite"],
        ["postgresql", "PostgreSQL"],
      ],
      current?.kind ?? "sqlite",
    );
    const host = text(old?.host ?? "localhost");
    const ssl = choice(
      [
        ["disable", messages.sslDisable],
        ["require", messages.sslRequire],
        ["verify", messages.sslVerify],
      ],
      old?.ssl ?? "disable",
    );
    // 離れたホストには、そのままの文字でパスワードと行を送らない
    let isChosen = old !== null;
    ssl.addEventListener("change", () => {
      isChosen = true;
    });
    host.addEventListener("input", () => {
      if (!isChosen) ssl.value = isLocal(host.value) ? "disable" : "require";
    });
    const password = text("", "password");
    password.autocomplete = "new-password";
    if (old?.hasPassword) password.placeholder = messages.passwordKept;
    const writable = text("", "checkbox");
    writable.checked = current?.writable ?? false;
    const error = element("p", { className: "error", hidden: true });
    error.setAttribute("role", "alert");
    const form = element(
      "form",
      {},
      field(messages.kind, kind, "kind"),
      field(messages.name, text(current?.name), "name"),
      field(
        messages.file,
        text(current?.kind === "sqlite" ? current.file : ""),
        "file",
        "sqlite",
      ),
      field(messages.host, host, "host", "server"),
      field(messages.port, text(String(old?.port ?? 5432)), "port", "server"),
      field(messages.database, text(old?.database), "database", "server"),
      field(messages.user, text(old?.user), "user", "server"),
      field(messages.password, password, "password", "server"),
      field(messages.ssl, ssl, "ssl", "server"),
      element("p", { className: "hint server" }, messages.readerHint),
      element(
        "label",
        { className: "check" },
        writable,
        element("span", {}, messages.writable),
      ),
      error,
    );
    const dialog = element("dialog", {}, form);
    const finish = (value: string | null | undefined) => {
      dialog.remove();
      resolve(value);
    };
    const attempt = async (action: () => Promise<string | null>) => {
      try {
        finish(await action());
      } catch (reason) {
        error.textContent = reasonOf(reason);
        error.hidden = false;
      }
    };
    const showKind = () => {
      form.dataset.kind = kind.value;
    };
    kind.addEventListener("change", showKind);
    showKind();

    let isSure = false;
    const remove = button(messages.remove, () => {
      if (!isSure) {
        isSure = true;
        remove.textContent = messages.confirmRemove;
        return;
      }
      void attempt(async () => {
        await request("remove", { connection: current?.name });
        return null;
      });
    });
    const save = button(messages.save, () => {}, { className: "primary" });
    save.type = "submit";
    form.append(
      element(
        "div",
        { className: "bar" },
        current ? remove : null,
        element("span", { className: "status" }),
        button(messages.cancel, () => finish(undefined)),
        save,
      ),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form)) as Values;
      const connection = toConnection(values, writable.checked);
      void attempt(async () => {
        await request("save", { connection, previous: current?.name ?? null });
        return values.name?.trim() ?? "";
      });
    });
    dialog.addEventListener("cancel", () => finish(undefined));
    document.body.append(dialog);
    dialog.showModal();
  });
}
