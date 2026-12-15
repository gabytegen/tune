---
name: report
description: Show what changed since the last /tune:up, from the user's own history and real limit readings. Run only when the user types /tune:report.
disable-model-invocation: true
model: sonnet
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/*), Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/*)
---

# /tune:report

1. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/tune.mjs" status`. If `lastApplied` is
   missing, say tune has not been applied yet and suggest /tune:up. Stop.
2. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/scan.mjs" --since <lastApplied> --metrics-only`.
   If fewer than 5 sessions, say it is too early and when to check again. Stop.
3. Compare with `firstBaseline.metrics` in a small table, per message where possible:
   limit hits per week, hours locked out, tokens per message, correction rate,
   interruptions per session, Opus share, long outputs per session.
   Say plainly what moved and what did not. These come from the history files, so call
   them estimates. Sessions got shorter if /tune:fresh was used, so do not compare
   per-session token totals.
4. If `~/.claude/tune/usage.jsonl` exists, run
   `node "${CLAUDE_PLUGIN_ROOT}/scripts/usage.mjs" --since <lastApplied>`. These are real
   limit readings from the status line. There are no readings from before tune, so
   show them as "since tuning" only. If it does not exist, say in one line: "No real limit
   readings yet: the status line only runs in Claude Code in a terminal, not in the
   desktop app or an IDE panel." Do not treat that as a fault.
5. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/savings.mjs" --since <lastApplied>` and show
   what tune's hooks did: helpers and sessions sent back to name a cheaper model, big
   reads replaced by a search and a range, long outputs shortened, and the two token
   figures as "kept out of your chats (estimate)". Leave out rows that are 0.
6. Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/tune.mjs" report-seen`.
7. End with one line: run /tune:up again for new fixes, or /tune:undo to reverse.
