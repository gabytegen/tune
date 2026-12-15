---
name: fresh
description: Start the next task in a clean, small chat without losing what matters. Saves a short handoff note that loads automatically after /clear. Use when the user types /tune:fresh, or when they start an unrelated task in a long chat.
argument-hint: "[what you'll do next]"
allowed-tools: Write(~/.claude/tune/handoff/**), Bash(mkdir -p ~/.claude/tune/handoff)
---

# /tune:fresh

Every reply in a long chat carries the whole chat with it. This saves only what the
next task needs, so the user can clear and keep going without re-explaining.

Next task (may be empty): `$ARGUMENTS`

1. Write the note to `~/.claude/tune/handoff/<folder>.md`, where `<folder>` is the
   current working directory with every `/` replaced by `-` (for `/Users/sam/app`:
   `-Users-sam-app.md`). At most 20 lines:
   - `Next:` the next task, if given
   - `Decisions:` what was decided that still holds (short bullets)
   - `Files:` paths that matter, a few words each
   - `Open:` anything unfinished, with the exact next step
   Leave out history, dead ends and anything already in CLAUDE.md or memory.
2. Reply with one line: "Saved. Type /clear and the note loads into the new chat."

Which to use when:
- `/tune:fresh` then `/clear`: switching to a different task; the next chat starts small.
- `/compact`: staying on the same task in a long chat.
- `/rewind` (Esc Esc): Claude went down a wrong path; jump back before it. Cheapest of all.
