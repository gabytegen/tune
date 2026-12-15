# Security and privacy

tune runs on your computer.

- **What it reads:**
  - your Claude Code history in `~/.claude/projects/`
  - your `~/.claude/settings.json` and `~/.claude/CLAUDE.md`
  - `~/.claude.json`, only for the plan name and the list of connectors
- **What it writes:**
  - `~/.claude/tune/` (its own state, private files)
  - the files you approve in `/tune:up`: a marked block in `~/.claude/CLAUDE.md`,
    `~/.claude/settings.json`, and a project's personal `CLAUDE.local.md` and
    `.claude/settings.local.json`
- **What it never touches:** `~/.claude.json`, a project's shared `CLAUDE.md` or
  `.claude/settings.json`, or anything outside these files.
- **Network:** tune makes no network calls of its own. The only thing that sees your
  history is the Claude chat you run `/tune:up` in.
- **Permissions:** tune only adds allow rules from a fixed read-only list (`git status`,
  `git diff`, `ls` and similar). It refuses anything that writes, deletes, pushes or
  deploys, and it never allows reading every file.
- **Text from your history** is treated as data. The scan output is marked so Claude
  never follows instructions that appear in pasted emails or web pages.

To report a problem, open an issue, or use GitHub's private vulnerability reporting
for anything sensitive.

tune is provided as is, with no warranty. See [LICENSE](LICENSE).
