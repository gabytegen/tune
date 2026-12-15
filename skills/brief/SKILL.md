---
name: brief
description: Make a big, vague request complete before doing it, so the work is right the first time. Use when the user types /tune:brief, or when a large task is missing its goal or what "done" looks like.
argument-hint: "<what you want done>"
---

# /tune:brief

Request: `$ARGUMENTS`

Keep the user's words; add only what is missing. Then do the work.

1. Check five parts: **goal** (what and why), **context** (files, data, past
   decisions, audience), **example** (a reference or past version), **output** (form,
   length, where it goes), **done** (how we know it is right).
2. Fill gaps yourself from CLAUDE.md, memory, the repo and this chat. A part you can
   fill with confidence is not a question.
3. If all five parts are now clear, just do the work; show nothing extra.
4. Otherwise ask about the rest in one AskUserQuestion call: at most 3 questions,
   multiple choice, recommended option first.
5. Show the brief in 5 short lines and start the work in the same reply. For a large
   code change, start in plan mode.

Do not lecture about prompts or show a before/after.
