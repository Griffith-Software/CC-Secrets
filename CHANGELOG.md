# Changelog

## 1.0.1

- The chat's transcript is no longer opened to find the chat's name. Outside the desktop app, the name you gave the chat
  comes from Claude Code itself.
- The panel and the value window now show that name too. Before, outside the desktop app, they showed only "This Chat".
- The plugin's details now include links to its source, support, privacy and terms, and its icon.
- The button under Add a Secret reads "Add" instead of "add".
- README: examples, support, and a fuller explanation of "Load secrets into every command".

## 1.0.0

First public release.

- Secrets at three scopes: one chat, each project (the desktop app's sidebar group, or the folder for a chat in no
  group) and every chat. When names clash, the most specific scope wins.
- Values are encrypted with AES-256-GCM. The key is kept by Windows Data Protection for the signed-in user.
  Nothing is stored in a project folder.
- A value is typed in a small window with the characters hidden (`request`), not in the chat.
- `run` gives one command the secrets as environment variables and replaces any value in its output with `[NAME]`,
  whether the command succeeds or fails, including values escaped for XML or JSON, URL-encoded or in base64. `--input` hands a password to a program that reads it on standard input.
- Every tool's output is masked the same way before Claude sees it, so a value a command wrote into a file stays
  hidden when Claude reads the file.
- `generate` makes a random password and saves it unseen. `show` shows a value to the person in a window, with a
  Copy button that keeps it out of clipboard history and cloud sync and clears the clipboard after 30 seconds.
- `list`, `remove`, `move` and `import` (from a .env file).
- At chat start Claude is told the names (never the values) and how to use them; a change made in the panel reaches
  Claude before the next message.
- The CC Secrets panel (`/secrets`): the names in each scope, with Add, Replace Value, Show Value, Move and Remove.
- Option, off by default: pass every Bash and PowerShell command through `run` instead of only those Claude passes
  itself.
- No command prints the values. Saves are made one at a time, and a lost key is never replaced while values saved
  under it remain.
- Windows only. On any other system it says so and does nothing.
