# Contributing

Issues and suggestions are welcome. Code changes need the author's permission (see LICENSE).

```
npm test          # unit tests, no dependencies
npm run check     # syntax check of every script
claude plugin validate .
```

To try your copy in Claude Code without installing it:

```
claude --plugin-dir /path/to/claude-tune
```

Rules of the road:
- **No dependencies.** The scripts run on plain Node.js 18+.
- **Hooks never fail a session.** Every error exits 0 quietly.
- **Nothing leaves the computer.**
- **Every change to the user's files is recorded, so `/tune:undo` can reverse it.**
- **Anything new that writes to the user's files needs a test in `test/apply.test.mjs`.**
