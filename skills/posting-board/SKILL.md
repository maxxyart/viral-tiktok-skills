---
name: posting-board
description: >
  Send approved carousels or videos to the posting board as tasks for a named account; the user posts
  by hand from a phone and marks tasks published with the post link. Also answers what is posted or
  left, manages board accounts, exports the database and pulls fresh views for analysis. Triggers:
  "отправляй на выкладку", "отправь на аккаунт", "закинь на доску", "доска выкладки", "добавь аккаунт
  на доску", "что выложено", "что осталось выложить", "подтяни просмотры", "posting board".
---

# Posting board

A board is a small Vercel app with tasks: one task = one post for one account. The agent creates tasks; people post from their phones; the database keeps what went where.

## 0. Find the board

Read `config.json` next to this file. `boardDir` is the board's folder; run every command as `node "<boardDir>/scripts/board.mjs" <command>`. If `config.json` is missing or the folder has no `.env.local`, set up a board first: copy `board/` from this skill to a folder with a Latin path, run `vercel login` if needed and `bash scripts/setup.sh posting-board` there, then write `{"boardDir": "<that folder>"}` to `config.json`. Details are in [board/README.md](board/README.md).

## 1. Resolve the account

- `accounts` lists known accounts with their phone links.
- Match the user's words to exactly one account. A handle may be given with or without @, as `tiktok:@handle`, or as a profile URL.
- If the account is new or the match is ambiguous, ask once for platform, handle and product, then `add-account <platform> @handle --product "<product>"`. Never guess a handle.

## 2. Write the task file

Send only finals the user approved. Write `posting.json` in the carousel's folder, one entry per post:

```json
{
  "account": "tiktok:@handle",
  "product": "YourApp",
  "batch": "yourapp-2026-11-10",
  "by": "claude",
  "posts": [
    {
      "hook": "exact cover text",
      "caption": "exact text to paste, hashtags included",
      "dir": "final",
      "sound": "track name or link, if suggested",
      "formula": "short slug of the reference formula",
      "reference": { "url": "https://www.tiktok.com/@.../photo/...", "views": 4274988, "saves": 249066 },
      "plannedFor": "2026-11-11",
      "notes": "anything the person posting must know"
    }
  ]
}
```

- `dir` takes the folder's images or videos in name order; use `files: [...]` to set the order explicitly. Paths are relative to the task file.
- `caption` is written in the audience's language and must be unique: posts are matched to analytics by caption, so the command rejects duplicates.
- Fill `reference`, `formula` and `hook` from the carousel's storyboard or provenance note when they exist; leave out what is unknown.
- A batch for several accounts goes in one file with `account` set per post.
- `by` is the agent that made the content: `claude` or `codex`.

## 3. Send

1. `send <file> --dry-run`, fix any error it reports.
2. `send <file>`. PNG slides are converted to JPEG on macOS unless `--keep-png`.
3. Reply with the task numbers and the board link the command prints. The link carries the access key: give it to the user only, never post it publicly.

## 4. Statuses and corrections

- People mark tasks published on the phone. The agent can do it too: `status <id> published --url <post link>`, or `status <id> todo` to return a task.
- Tasks cannot be edited. To fix one, `cancel <id>` and send a corrected task.
- `list --account @handle --status todo|published` shows what is left or done.
- Never post to a social network. The board only prepares the post; a person publishes it.

## 5. Analysis

- `export` writes `<boardDir>/data/board.sqlite` (tables `accounts`, `posts`, `media`, `events`, `metrics`) and `posts.csv`.
- `metrics` pulls current views, likes, comments, shares and saves for published posts that have a link, and appends a snapshot to `metrics`. It needs `SCRAPE_CREATORS_API_KEY`: run it as `node --env-file=<path to .env> "<boardDir>/scripts/board.mjs" metrics`.
- Answer questions with SQL on `board.sqlite`, e.g. views by account, formula, hook or batch, posts without a link, time from task to publish. Name posts by number with their links.

## Limits

On the free Vercel plan the Blob store allows 2,000 writes a month: each slide is one write, each send or status change two. That is roughly 150 carousels a month. Past the limit the free plan blocks the store for 30 days; on Pro the extra is billed. Say this when a batch would get close.
