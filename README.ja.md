# tako-db

[English](./README.md)

データベースのテーブル、つながり、クエリの結果を、会話の隣で Claude と一緒に見られます。SQLite と PostgreSQL に対応しています。[tako](https://github.com/yuske-nakajima/tako) のプラグインです。tako は、Claude のセッションを動かし、画面を足していく手元のアプリです。

## 入れ方

```bash
npx @yuske-nakajima/tako plugin add https://github.com/yuske-nakajima/tako-db.git
```

ペインは Windows では開きません。

## データベースを足す

tako のサイドバーから「Database」を開き、「+」を押して、SQLite のファイルか、PostgreSQL の接続先を入れます。

内容は `~/.tako/data/db/connections.json` に保存します。読めるのは、あなたのユーザーアカウントだけです。パスワードは、暗号化せずにそのまま保存します。このプラグインが Claude に渡すのは、接続に付けた名前だけです。ホスト、ユーザー、パスワード、ファイルのパスは、エラーの文にもログにも出しません。ただし PostgreSQL では、`SELECT current_user` のように、サーバーのアドレスやユーザーの名前をクエリで読めます。

**PostgreSQL では、`SELECT` だけを許したロールを使ってください。** このプラグインは読み取り専用のトランザクションで読みますが、データベースにある関数は、ロールに許された範囲のことを実行できます。

## ペイン

- データ: テーブルの行を、主キーの順に並べます。列の名前を押すと並べ替え、「絞り込み」で値の一部から探せます。続きは、スクロールすると読み込みます
- 構造: 列、キー、索引と、外部キーでつながるテーブルを示します
- ER 図: すべてのテーブルか、選んだテーブルとつながりのあるものを示します
- クエリ: 行を読む SQL を 1 文ずつ実行し、途中で止められます。履歴には、あなたと Claude が実行したものが残り、接続を外すか、別のデータベースに変えると消えます
- 値をダブルクリックすると、100 万文字までを読めます。「CSV を保存」は新しいタブを開き、10 万行、約 1 億文字までを保存します。表計算ソフトが数式として実行する文字の前には、`'` を付けます
- 値を選び、下の欄に質問を書いて「Claude に聞く」を押すと、選んだ場所と値を会話に送ります

| 行の表での操作 | キー |
| --- | --- |
| 移る | ↑ ↓ ← → PageUp PageDown |
| 値をすべて読む | Enter |
| 値をコピーする | ⌘ / Ctrl + C |
| クエリを実行する | ⌘ / Ctrl + Enter（SQL の欄） |

## Claude と使う

「注文が多い顧客は？」「その列を見せて」と頼みます。Claude は構造を読み、クエリを実行して結果を会話の中に表で出し、ペインのテーブル、列、行を光らせます。Claude が読んだ行は、会話に残ります。

Claude がデータを変えられるのは、接続の設定で「Claude による変更を許す」を入れたときだけです。許可の設定にかかわらず、1 文ごとに、SQL を見て承認します。この確認には Claude Code 2.1.199 以降が要ります。**それより古い版では許可の設定に従うので、入れないでください。** ペインからはデータを変えません。

## 開発

```bash
mise install
pnpm install
pnpm run dev:plugin
npx @yuske-nakajima/tako plugin link .dev-plugin
```

`dev:plugin` は、手元のビルドを動かす写しを作ります。変更したら、もう一度実行して tako を起動し直します。
公開の手順は [docs/releasing.md](./docs/releasing.md) にあります。

Anthropic の公式製品ではなく、Anthropic の提携製品でもありません。

## ライセンス

[MIT](./LICENSE)。ER 図は、依存として入る [Mermaid](https://mermaid.js.org/)（MIT）で描きます。
