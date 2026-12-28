# Pages

A Page is a document a Bot writes for you to keep, such as a report, plan, or dashboard. The Bot can update it in place.

On desktop, select a preview in chat to open the latest version across the window. You can keep typing in the floating composer. Select the reply above it or the close button to return to chat.

This document lists what a Page can hold, how the viewers show it, and how it is kept safe.

## Tools

| Tool | Input | Output |
|---|---|---|
| `write_page` | `title`, `content` | `{id, title, version}` |
| `edit_page` | `id`, and `title`, `content`, or `replacements`. `version` is optional. | `{id, title, version}` |
| `read_page` | `id`, `offset?` | A line of JSON with the `id`, `title`, `version`, and `updatedAt`, then the content |
| `list_pages` | | One line of JSON for each Page, with the newest change first |

The four tools run without a question, because they change only Pages. To be asked first, or to turn one off, set a rule for it under **Settings > Permissions**.

`edit_page` saves the next version of the same Page. Each entry in `replacements` is `{find, replace}`, and `find` must be on the Page exactly once. If you give the `version` that you read, the edit is refused when the Page has changed since then.

`read_page` cuts a long Page at `outputLimitBytes`, and says which `offset` gives the rest.

A call that fails says why and saves nothing. An unknown `id` is an error.

## Content

The content is Markdown with tables, up to 100,000 characters. A Page can hold up to 40 of these blocks:

| Block | Holds |
|---|---|
| ` ```mermaid ` | A flowchart, state, sequence, class, or ER diagram. Other Mermaid diagrams are refused. |
| ` ```chart ` | JSON with `type` (`bar`, `line`, `area`, or `donut`), `title`, `labels`, `series`, and the optional `unit` and `stacked` |
| ` ```kpi ` | JSON with `items`, each with `label`, `value`, and the optional `unit`, `change`, `changeLabel`, `better`, and `trend` |

`src/pages/blocks.ts` has the exact schemas.

A chart has up to 8 series and 60 labels. You can hide a series with its name in the legend, read the values of a point with the pointer, a tap, or the Tab key, and open the numbers as a table.

## HTTP API

| Request | Body | Reply |
|---|---|---|
| `GET /v1/pages` | | `{pages}` |
| `GET /v1/pages/:id?version=&theme=` | | The Page with its `html`, its `revisions`, and its `share`. `theme` is `light`, `dark`, or `auto`. |
| `GET /v1/pages/:id/export?format=&version=` | | `{name, type, text}`. `format` is `markdown` or `html`. |
| `PUT /v1/pages/:id/share` | | `{share}`, with the `path`, the `url` on this computer, and the `tailscaleUrl` |
| `DELETE /v1/pages/:id/share` | | `{share: null}`. The link stops working. |
| `GET /share/:token` | | The newest version of a shared Page, as HTML. It needs no token of `agentd`. |

## Share links

A link shows the newest version of one Page, read-only. It does not show the chat, the earlier versions, or the id of the Page. The last part of the link is 256 random bits, and only you can make or turn off a link. No Bot has a tool for it.

`agentd` listens on `127.0.0.1` only. The [relay for the iPhone app](../apps/mobile/README.md) carries the link to your tailnet, so `tailscaleUrl` is `null` while the relay does not run on port 7718. Restart a relay from before this feature.

## Safety

The content of a Page is untrusted, because a web page or a file can mislead the Bot that writes it.

- `agentd` makes the HTML, and every viewer, export, and link uses that one result. A tag in the content becomes text. The only links that work are `https`, `http`, and `mailto`. An image becomes a link.
- The result has no scripts. Its content security policy allows none, and no request to another address. Charts react through CSS alone.
- A diagram is an SVG inside `<img>`, where a browser runs no script and loads nothing. One separate thread draws diagrams, and it is ended when one takes too long, because the layout of a dense diagram can take a minute. The thread stays for a few seconds after a drawing, so that a quick run of edits does not start a new one each time, and then it is ended. A thread that stays is also replaced after a few batches, or once it has drawn as many diagrams as one Page can hold, so its memory does not keep growing.
- The desktop app shows the document in a sandboxed frame without scripts or an origin. The iPhone app shows it in a web view with JavaScript off. A web link opens in your browser. The desktop app does not open `mailto` links.
- The Markdown export writes tags and unsafe links as text and images as links, so another Markdown viewer does not run or load them either.
- `agentd` removes known secrets when it saves a Page, when it reads one, and from the finished HTML. It refuses to save a Page that writes a secret with escapes, such as `sk\_live`.

## Code

| Path | Contents |
|---|---|
| `src/pages/` | Store, tools, renderer, routes, and share links |
| `app/src/components/pages/`, `app/src/core/pages.ts` | Card, viewer, and share dialog of the desktop app |
| `apps/mobile/src/pages/` | Card, viewer, and menu of the iPhone app |
| `src-tauri/src/pages.rs` | The three commands of the desktop shell |

The store makes its own two tables, `page_revisions` and `page_shares`, when `agentd` starts. A later change to them needs an entry in `MIGRATIONS` in `src/db.ts`.
