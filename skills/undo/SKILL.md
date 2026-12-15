---
name: undo
description: Reverse the last /tune:up, change by change. Run only when the user types /tune:undo.
disable-model-invocation: true
allowed-tools: Bash(node ${CLAUDE_PLUGIN_ROOT}/scripts/*), Bash(node "${CLAUDE_PLUGIN_ROOT}/scripts/*)
---

Run `node "${CLAUDE_PLUGIN_ROOT}/scripts/tune.mjs" undo` and show its output as is.
Then one line: "Type /clear for the old setup to take effect."
