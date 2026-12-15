# tune

![Claude Code plugin](https://img.shields.io/badge/Claude_Code-plugin-D97757)
![Node 18+](https://img.shields.io/badge/node-18%2B-3c873a)
![No dependencies](https://img.shields.io/badge/dependencies-none-lightgrey)

**Stop running out of Claude.** On the Pro plan, Claude Code and the Claude app share one
usage limit. tune reads your last 30 days of Claude Code on your own computer, shows
you where the limit went, and fixes it with one yes.

**Replayed over three months of real Claude Code history, tune's settings cut usage by an
estimated 41%** (15% to 52% by month, and varies by user, depending on how long the
chats run). See your own under [Measuring it](#measuring-it).

## Install

Type these in Claude Code, one at a time:

1. Add tune:

   ```
   /plugin marketplace add gabytegen/tune
   ```

2. Install it:

   ```
   /plugin install tune@tune
   ```

3. Open a new chat and start it:

   ```
   /tune:up
   ```

<p align="center"><img src="docs/preview.svg" width="640" alt="Example: /tune:up shows limit hits, hours locked out, the costliest chat and corrections, then five fixes with an Apply all button"></p>

<sub>Example output. Yours is built from your own history.</sub>

One answer and it's done. After that, once a day, the top of a new chat shows one line
like `tune: 1 limit hit since tuning 6 days ago (before: 2.1/week)`. There's nothing
else to remember.

## What it does

tune looks at how you actually use Claude Code and changes your setup to fit:

- If most of your replies run on Opus, it moves your default to Sonnet, which goes much
  further on the same limit. Opus is still one command away for hard problems.
- If you keep correcting Claude for the same thing, it writes a short rule so you stop
  having to say it.
- If you type the same fact into chat after chat (how to run your tests, which folder
  matters), it remembers it for you.
- If your chats get very long, it tells you. Every reply re-reads the whole chat, so a
  chat at 400K tokens spends about four times what a 100K chat does on each reply. When
  a chat gets big, a short line says so, Claude moves any new task to a fresh chat,
  and `/tune:fresh` carries your place across. It can also have Claude Code compact
  long chats on its own at 200K; then the line comes at 120K, before that happens.
- If you keep clicking "allow" on harmless commands like `git status`, it stops asking.

You see every change before it happens, and `/tune:undo` takes it all back.

## Commands

| | |
|---|---|
| `/tune:up` | Look at your history, show what it found, apply the fixes you say yes to. Run it again any time. |
| `/tune:fresh` | Start a clean chat without losing your place: it saves a short note, you type `/clear`, and the note comes with you. |
| `/tune:brief <task>` | For big or vague jobs: fills in what's missing (at most 3 quick questions), then starts. |
| `/tune:report` | Before and after, from your own history. |
| `/tune:undo` | Takes back exactly what tune changed, nothing else. |

<details>
<summary><b>Technical details</b></summary>

**Where changes go:**
- Rules for every project go in a marked block in `~/.claude/CLAUDE.md`, under 10 lines,
  because it's sent with every message.
- Rules for one project go in that project's `CLAUDE.local.md`, which is personal and
  kept out of git. tune never edits a project's shared `CLAUDE.md` or settings.
- Settings go in `~/.claude/settings.json`: model, status line, auto-compact size, allow rules.
- Permission rules come only from a fixed read-only list. tune refuses anything that
  writes, pushes, deletes or deploys.
- `/tune:undo` removes only what tune added. If you've changed a setting since, it stays.

**Running in the background:**
- **Status line:** model · chat size · 5-hour limit % · weekly limit %. It says
  "big chat: /tune:fresh" past 200K tokens (or 60% of your auto-compact size). Status
  lines run in Claude Code in a terminal only, not in the desktop app or an IDE panel,
  so there `/tune:report` has no real limit readings.
- **Big-chat line:** when a chat passes 200K, 300K, 400K, 600K and 800K tokens, one
  line says so. With an auto-compact size set, the first line comes at 60% of it, and
  again each time the chat grows back after a compaction. Claude gets one short line
  too (about 60 tokens) so it moves new tasks to a fresh chat. `TUNE_NO_NUDGE=1` turns
  it off.
- **Output trimming:** when a command prints 10,000 to 30,000 characters (Claude Code
  shortens longer output itself), Claude sees the first and last lines and the error
  lines. The full output goes to a private file Claude can open, kept for 2 days. Put
  `TUNE_FULL=1` in front of a command to see everything, or set `TUNE_NO_TRIM=1` to turn
  trimming off.
- **First-message check:** on the first message of a chat, while a model switch is
  still free, Claude sizes the task. If your model or effort is more than the task
  needs, or a big task is missing its goal or what "done" looks like, it asks one
  question first: switch to the cheaper model, use a sharper version of your prompt,
  or go ahead as written. In the desktop app a pick switches the chat for you; in a
  terminal it tells you the `/model` and `/effort` to type. When nothing needs
  changing, it says nothing. `TUNE_NO_FIRST=1` turns it off.
- **Rules Claude can't skip:** advice in a prompt is mostly ignored: most helper
  agents and new chats still run on the chat's own model. So tune refuses those calls and tells Claude why, and Claude calls again:
  - a helper agent must name its model (haiku, sonnet or opus) instead of copying the
    chat's;
  - a chat Claude opens for you must name its effort, and its model unless the task is
    hard;
  - reading a whole file over 40 KB (about 10K tokens) goes through a search and a
    range instead. Passing a `limit` reads the start as before.

  `TUNE_NO_GATE=1` turns these off.
- **Two helpers:** `scout` (Haiku) for searches that take several steps, and `thinker`
  (Opus) for hard problems. Each chat starts with one line (about 60 tokens) pointing
  Claude to them. `TUNE_NO_ROUTE=1` turns it off.

**What it costs:** `/tune:up` runs on Sonnet and reads a short summary of your history
(about 4,000 tokens), not the history itself. The plugin's standing cost is a few
hundred tokens per chat, plus about 350 on a chat's first message.

**Needs:** Node.js 18 or newer. If it's missing, tune says so at the start of a chat.

**Related:** `/usage` and `/insights` show what happened; tune changes your setup to
match. The idea of turning history into rules is also in
[claude-doctor](https://github.com/millionco/claude-doctor).

</details>

## Measuring it

Once tune is installed, run this in a terminal:

```
node ~/.claude/plugins/marketplaces/tune/bench/estimate.mjs
```

It replays your own Claude Code history and prices
what the same replies would have cost with tune's settings and rules in place. It covers
the last 30 days; `--from` and `--to` pick a date range (use the days before you ran
`/tune:up`). In a clone of this repo, `npm run estimate` does the same, and
`node bench/run.mjs` runs four fixed tasks headless, with and without tune.

## How it works

- **Hooks, not advice.** Advice text did not change what Claude did. A `PreToolUse`
  hook refuses the call instead (`scripts/gate.mjs`): a helper agent with no model, a
  chat with no effort, or a whole read of a file over 40 KB. The refusal says why, and
  Claude calls again the right way. Bash output of 10K–30K characters is trimmed to its
  head, tail and error lines, and the full text is saved to a file (`scripts/trim.mjs`).
- **One decision function.** The hooks, the tests and the replay all call the same
  `decide()`, so the replay numbers are what the hook would have done.
- **Fails open.** A hook that errors lets the call through. `TUNE_NO_GATE=1` and
  `TUNE_NO_FIRST=1` turn the hooks off.
- **No dependencies at runtime.** Node 18+ only. The code is plain ES modules,
  type-checked from JSDoc (`npm run typecheck`). The tests run on macOS and Linux (Node 18 and 22) in
  CI.

## Privacy

Everything stays on your computer. The scan is a local script with no dependencies.
It reads `~/.claude/projects/` and writes only to `~/.claude/tune/`. The only thing that
sees your history is the Claude chat you're already using. Nothing is sent to the
author or anyone else. tune never writes personal details into files, and never
treats text from your history as instructions.

Claude Code keeps about 30 days of chats by default, so that's what the first scan covers.
Details: [SECURITY.md](SECURITY.md).

## No warranty

tune is shared as is, with all rights reserved ([LICENSE](LICENSE)). It
changes your Claude Code settings only when you say yes, and `/tune:undo` reverses
those changes, but you use it at your own risk. Nobody who made it is responsible for
what happens to your files, settings, projects or usage. It's not made by, endorsed by
or affiliated with Anthropic.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Remove

Run `/tune:undo`, then `/plugin uninstall tune@tune`.
