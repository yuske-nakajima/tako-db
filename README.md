# tako-db

[日本語](./README.ja.md)

See the tables, relations, and query results of a database beside the conversation, and look into it together with Claude. Works with SQLite and PostgreSQL. A plugin for [tako](https://github.com/yuske-nakajima/tako), a local app that runs Claude sessions and adds views to them.

## Install

```bash
npx @yuske-nakajima/tako plugin add https://github.com/yuske-nakajima/tako-db.git
```

The pane does not open on Windows.

## Add a database

Open "Database" from tako's sidebar, press "+", and choose a SQLite file or enter how to reach a PostgreSQL server.

The details are kept in `~/.tako/data/db/connections.json`, which only your user account can read. The password is stored there as plain text. The plugin gives Claude only the name you gave the connection, and keeps the host, user, password, and file path out of error messages and logs. On PostgreSQL, a query can still ask the server for its own address or user name, such as `SELECT current_user`.

**For PostgreSQL, use a role that only has `SELECT`.** The plugin reads in a read-only transaction, but a function in your database can still do what its role is allowed to do.

## The pane

- Data: a table's rows, in the order of its primary key. Press a column name to sort, and "Filter" to narrow by part of a value. More rows load as you scroll
- Structure: columns, keys, indexes, and the tables on both sides of each foreign key
- ER diagram: every table, or only the ones connected to the table you selected
- Query: run one statement that reads rows, and stop it while it runs. History keeps the queries that you and Claude ran, until you remove the connection or point it at another database
- Double-click a value to read all of it, up to 1,000,000 characters. "Save CSV" opens a new tab and downloads up to 100,000 rows. If there were more, the file is named `result-first-100000-rows.csv`. A result over about 100 million characters is not saved. A `'` is added before text that a spreadsheet would run as a formula
- Select a value, type a question at the bottom, and press "Ask Claude" to send the place and the value to the conversation

| In the rows | Keyboard |
| --- | --- |
| Move | ↑ ↓ ← → PageUp PageDown |
| Read all of a value | Enter |
| Copy a value | ⌘ / Ctrl + C |
| Run the query | ⌘ / Ctrl + Enter (in the SQL box) |

## With Claude

Ask "which customers ordered the most?" or "show me that column". Claude reads the schema, runs a query whose result appears as a table in the conversation, and lights up the table, column, or row in the pane. The table starts with the rows Claude received. Scroll or press "Read more rows" to run the query again and read the rest. The rows that Claude reads become part of the conversation.

Claude can change data only if you turn on "Let Claude change data" for that connection, and you approve every statement after reading it, whatever your permission settings are. This needs Claude Code 2.1.199 or later: **on an older version, your permission settings decide, so leave it off.** The pane itself never changes data.

## Develop

```bash
mise install
pnpm install
pnpm run dev:plugin
npx @yuske-nakajima/tako plugin link .dev-plugin
```

`dev:plugin` builds the plugin and writes a copy that runs your local build. After a change, run it again and restart tako.
See [docs/releasing.md](./docs/releasing.md) (Japanese) for releases.

This is not an official Anthropic product and is not affiliated with Anthropic.

## License

[MIT](./LICENSE). ER diagrams are drawn with [Mermaid](https://mermaid.js.org/) (MIT), which is installed as a dependency.
