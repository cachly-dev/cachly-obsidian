# cachly for your vault

**Explain it once. Every AI knows it.** Your AI tools' lessons, as notes in your vault.

## Start in 3 steps (about 2 minutes)

1. **Get a free API key:** [create a free cachly account and key](https://cachly.dev/setup-ai?utm_source=obsidian&utm_medium=plugin&utm_campaign=readme).
2. **Paste it:** open *Settings > cachly*, paste the key (starts with `cky_`). The plugin checks it and lists your Brains. With one Brain it is picked for you, with several you choose from a list.
3. **Sync:** click **Sync now** (or the ribbon icon, or the command **Sync lessons**). The notes appear in the folder `cachly/`.

New account, no lessons yet? That is normal: lessons appear once your AI tools (Claude Code, Cursor, Copilot, Windsurf, Codex, Gemini CLI, JetBrains) learn something. [Connect a tool](https://cachly.dev/setup-ai?utm_source=obsidian&utm_medium=plugin&utm_campaign=readme) and sync again.

## What is cachly?

cachly keeps what you explain to your AI tools: the fixes, decisions and traps of a project. Claude Code, Cursor, Copilot, Windsurf, Codex, Gemini CLI and JetBrains read the same experience. This plugin puts those lessons into your vault as Markdown notes, so you can read, search and link them like any other note.

What the built-in memory of an AI vendor keeps is your preferences. cachly keeps what a project has learned, for a team or a whole company, across every tool.

## What it does

- Command **Sync lessons** (shown as "cachly: Sync lessons") and a ribbon icon fetch all lessons of one cachly Brain.
- One note per lesson, in the folder `cachly/` (changeable). The front matter holds `cachly_id`, `topic`, `outcome`, `severity`, `tags` and `date`. The body holds what worked, what failed, commands and files.
- An overview note `cachly/README.md` lists all lessons by category.
- Optional automatic sync: off, every 15 minutes, 60 minutes or 6 hours (also once at start).
- Lessons that no longer exist in cachly are moved to `cachly/_archiv/`. Nothing is deleted.
- Your own notes in the folder (notes without `cachly_id`) are never touched.

## Graph view

Lessons link to hub notes, so the graph view shows a network instead of a star:

- **Topic hub** `cachly/topics/<prefix>.md`: the part of the topic before the first `:` (`deploy:staging-migrate-first` links to `deploy`). Topics without `:` get no topic hub.
- **Author hub** `cachly/people/<author>.md`: only when the lesson carries an `author` in cachly.
- **File hub** `cachly/files/<slug>.md`: one per file path of the lesson (`src/pay/client.ts` becomes `src-pay-client-ts`, shown as `src/pay/client.ts`). Windows paths with backslashes give the same hub.

A lesson note then reads, for example: `Topic: [[cachly/topics/deploy|deploy]]` and `- [[cachly/files/src-pay-client-ts|src/pay/client.ts]]`. Each hub note has `cachly_hub: true` in its front matter and lists the linked lessons.

The plugin manages only notes with `cachly_id` or `cachly_hub: true`. Hubs that no lesson links to any more are moved to `cachly/_archiv/`, like lessons. If a note of yours already sits at a hub path, it stays untouched and the hub is written next to it as `<name>-cachly.md`. Tip: filter the graph by the folder `cachly/` or by the property `cachly_hub` to show or hide hubs.

## Two-way sync (opt-in, off by default)

By default the sync is one way: from cachly into the vault. Every sync overwrites the lesson notes in the target folder with the current state in cachly. Nothing leaves your vault.

Version 0.3.0 adds an optional way back. It does nothing until you switch on **Enable pushing notes to Brain** in the settings.

- **What can be uploaded:** only Markdown notes in the shared folder (default `cachly/shared`), or notes with `cachly_sync: true` in their properties. Never `README.md`, `_archiv/`, the hub folders, hidden folders, files larger than 32 KB or attachments.
- **Secrets stay home:** before any upload the plugin checks the note for key-like text (`cky_`, `ghp_`, `sk-`, `sk_live_`, `AKIA`, private keys, `postgres://user:pass@`). On a hit it uploads nothing and tells you which note to clean up, without repeating the text.
- **Only changes are sent:** the plugin keeps a SHA-256 hash per note in its own data file (your note is not rewritten). An unchanged note is not uploaded again.
- **Commands:** **Push current note to Brain** uploads the open note. For a note that came from the Brain, the plugin first checks whether the Brain changed that lesson since your last sync, and asks before overwriting. **Sync both ways now** pulls, then pushes the shared folder.
- **Auto-push on save** (off by default, needs pushing enabled): uploads an opted-in note 3 seconds after you stop editing.
- **Pull never touches your shared folder:** it does not archive, overwrite or create notes there.

Example note:

```markdown
---
cachly_sync: true
topic: db:postgres-connection-pool
outcome: success
severity: major
visibility: team
tags: [postgres, performance]
file_paths: [api/internal/db/pool.go]
---

## What worked
Set `max_open_conns=25`.

## What failed
200 connections without pgbouncer caused latency spikes.
```

Without front matter, the topic becomes `obsidian:<file-name>` and the whole note becomes "what worked" (shortened to 4000 characters). `outcome` defaults to `success`; `visibility` defaults to your setting (`team` or `private`).

Brain notes (with `cachly_id`) are never part of the automatic push. If you edit one in the vault and do not push it, the next pull overwrites it, as before. To keep your own notes about a lesson, put them in a note outside the target folder and link to the lesson.

If cachly reports that an export is incomplete, the plugin writes what it got and archives nothing.

## Setup

1. You need a cachly account and a Brain. A free plan exists: <https://cachly.dev/sign-up?utm_source=obsidian&utm_medium=plugin&utm_campaign=readme>. Create the key at <https://cachly.dev/setup-ai?utm_source=obsidian&utm_medium=plugin&utm_campaign=readme>.
2. Install the plugin and open its settings (or run the command **Set up**).
3. Paste your **API key**. The plugin lists your Brains: one Brain is selected automatically, several appear in a dropdown. A Brain that is not in the list (for example shared with you) can be added by its **Brain ID** under *Advanced*.
4. Click **Sync now**. Leave the base URL at `https://api.cachly.dev`.

If something goes wrong, the message says what to do next: a wrong key, a deleted Brain, no connection or a server pause each have their own text.

## Network use and data (disclosure)

- **Server:** only the cachly API, by default `https://api.cachly.dev`. You can change the address in the settings, for example for a self-hosted cachly. No other server is contacted.
- **What is sent:** one `GET` request to `/api/v1/instances` (to list your Brains in the settings) and one to `/api/v1/instances/<Brain ID>/export` with your API key in the `Authorization` header. No note, file name or other content of your vault is sent. No telemetry, no ads, no analytics.
- **Only with two-way sync switched on:** one `POST` to `/api/v1/instances/<Brain ID>/learn` per uploaded note, with the topic, texts, tags and file paths of that note. Only notes you opted in are sent (see above). The server also removes secrets and checks for injected instructions.
- **What is received:** the lessons of that Brain (topic, outcome, severity, tags, texts, commands, file paths, date). They are written as notes into your vault.
- **Account required:** yes. You need a cachly account, an API key and a Brain.
- **Where the data lives:** cachly stores lessons on servers in Germany. Network calls use Obsidian's `requestUrl`.
- **API key storage:** the key is saved in the plugin data file `.obsidian/plugins/cachly/data.json` in your vault, in plain text, as Obsidian offers no safer place for plugins. It is shown masked in the settings. Do not publish or share that file, and keep `.obsidian/` out of public repositories and shared sync folders. If a key leaks, revoke it in the cachly dashboard.
- Links to cachly.dev in the plugin carry `utm_source=obsidian` so cachly can count visits from the plugin. Nothing else is sent when you click them.
- The plugin writes only inside the target folder. It reads other notes only when two-way sync is on, and only to decide what to upload. It uses no `eval`, no `innerHTML` and no desktop-only APIs, so it also works on mobile.

## Build from source

```bash
npm ci
npm run build   # type check + main.js
npm test
```

Copy `main.js` and `manifest.json` into `<vault>/.obsidian/plugins/cachly/`.

## License

Apache-2.0, like the cachly MCP server. See `LICENSE`.
