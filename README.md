# CC Secrets

Secrets for Claude Code. API keys, tokens and passwords are encrypted on your computer, typed in a small window
instead of the chat, and given to the commands Claude runs as environment variables. Claude works with the names;
it is not shown the values.

**Product page:** [griffith.software/CCSecrets](https://griffith.software/CCSecrets)

Version 1.0.0. Windows only.

## What It Does

- **Keeps values out of the chat.** When a task needs a key, Claude asks for it by name and a window opens on your
  screen. You type the value there, with the characters hidden. Claude is told only that it was saved.
- **Keeps values out of your projects.** Everything is stored under `~/.claude/cc-secrets/`. Nothing is written in
  a project folder, so nothing can end up in a repository or an archive.
- **Gives commands what they need.** Claude runs a command that needs secrets through CC Secrets, which sets them
  as environment variables for that one command.
- **Masks output.** If a value appears in what a command prints, or in anything else a tool hands Claude (a file it
  reads, say), Claude sees `[NAME]` in its place, whether the command succeeded or failed. Values are also caught
  escaped for XML or JSON, URL-encoded and in base64.
- **Takes over password prompts.** A script that would stop and ask you for a password (a signing key, a keystore)
  can get it from CC Secrets instead, so Claude can run the step.
- **Makes passwords.** Claude can have a new random password made and saved without anyone seeing it. You can look
  at it later in a window and copy it.

## Three Scopes

| Scope | Applies to |
| --- | --- |
| This chat | one chat |
| Project | every chat in the project: its sidebar group in the desktop app, or its folder for a chat in no group |
| Global | every chat |

When two scopes hold the same name, the most specific one is used: this chat, then the project, then global. So a
project can use its own `STRIPE_API_KEY` while every other chat uses the global one.

A project's secrets are tied to the sidebar group's ID, so renaming the group changes nothing. Filing a chat under
another group switches which project secrets it gets.

## Using It

Ask Claude in your own words:

- "Save my Cloudflare API token for this project."
- "Deploy it." (Claude asks for the token if it isn't saved yet.)
- "Make a password for the upload key and build the signed bundle."
- "Show me the upload key password so I can back it up."
- "Bring this .env file into CC Secrets."
- "What secrets does this chat have?"

Or type `/secrets` to open the panel.

## The CC Secrets Panel

`/secrets` on its own opens a pane beside the chat that lists the names in each scope. From there you can:

- **Add a Secret:** type a name and press Enter. The value window opens, where you also choose the scope.
- **Replace Value:** type a new value for a name.
- **Show Value:** open a window that shows the value, with a Copy button. A copied value is kept out of Windows'
  clipboard history and cloud clipboard, and the clipboard is cleared after 30 seconds unless you've copied something
  else since.
- **Move:** move a secret to another scope.
- **Remove:** press once, then press **Confirm Remove**.

The panel holds names only. A change made in the panel is passed to Claude before your next message.

## How It Works

- Each scope is one JSON file under `~/.claude/cc-secrets/`. A file holds each secret's name in plain text and its
  value encrypted with AES-256-GCM.
- The encryption key is 32 random bytes made the first time you save a secret. It is kept
  for your user account by Windows Data Protection: the protected key is the file `master.key`, which another user or
  another computer can't open.
- At chat start a hook tells Claude the names available in the chat and how to use them. Before each message
  another hook checks whether the names changed.
- `run` decrypts the values, starts your command in Bash or PowerShell with them in its environment, and passes the
  command's output through the masker on its way out.
- After every tool Claude uses, a hook masks any value in what the tool returned. A chat with no secrets skips this.
- Changes to the store are made one at a time, so the panel and Claude saving at once don't lose a secret.

## Command Line

Claude uses this for you; you can run it yourself too.

```
node scripts/secrets.js [--root DIR] [--session ID] <command>
```

| Command | What it does |
| --- | --- |
| `list` | the names in each scope |
| `run --shell bash\|powershell -- <command>` | run a command with the secrets set; `--stdin` reads the command from standard input; `--input NAME[,NAME]` sends values to the command's standard input |
| `request NAME [--scope chat\|project\|global]` | open the window to type a value, then save it |
| `generate NAME [--length N]` | make a random password (12 to 128 letters and digits, 32 by default) and save it unseen; refuses to replace an existing secret |
| `show NAME` | show the value in a window |
| `set NAME --stdin` | save a value read from standard input |
| `remove NAME [--scope ...]` | delete a secret |
| `move NAME --to chat\|project\|global` | move a secret to another scope |
| `import FILE` | save every `NAME=value` line of a .env file |

Names are environment variable names: letters, digits and underscores. Names the system uses itself, such as
`PATH`, are refused.

## Options

Set with `claude plugin configure cc-secrets@cc-secrets`.

- **Node.js path:** where `node` is, if it isn't on your PATH.
- **Load secrets into every command:** off by default. When on, every Bash and PowerShell command Claude runs is
  passed through `run`, so it gets the secrets and its output is masked. Your permission rules see the wrapped command
  (in PowerShell the command itself is in base64), and each command runs in a shell of its own, so a `cd` or a
  variable doesn't carry over to the next one.

## Install

You need Windows, Claude Code, Node.js 22 or later, and Git Bash (Claude Code's usual shell for hooks on Windows).

**From GitHub.** In Claude Code 2.1.275 or later, type:

```
/plugin install cc-secrets --marketplace Griffith-Software/CC-Secrets
```

Or, from your shell:

```bash
claude plugin marketplace add Griffith-Software/CC-Secrets
```

```bash
claude plugin install cc-secrets@cc-secrets
```

**From the zip.** Unzip `CCSecrets_v<version>.zip` somewhere it can stay, such as your Documents folder. The
`CCSecrets` folder inside is its own plugin marketplace, and Claude Code runs the plugin from it, so keep the folder:

```bash
claude plugin marketplace add "/path/to/CCSecrets"
```

```bash
claude plugin install cc-secrets@cc-secrets
```

Start a new chat afterwards.

**After a new version**, update the install, then start a new chat. If you installed from the zip, unzip the new
version over the old folder first.

```bash
claude plugin update cc-secrets@cc-secrets
```

### If `node` Isn't on Your PATH

Point the plugin at Node with its **Node.js Path** option: the full path to `node.exe` or the folder it's in.

```bash
claude plugin install cc-secrets@cc-secrets --config "node_path=C:/path/to/node-v22-win-x64/node.exe"
```

## What It Reads and Changes

- Reads and writes `~/.claude/cc-secrets/` (the secrets, the protected key, and two small records per
  chat: which names Claude was last told, and where the chat's name was found).
- Reads the desktop app's own files to find a chat's name and sidebar group. It doesn't change them.
- Reads the chat's transcript file for the chat's name when the desktop app doesn't give one.
- Opens windows on your screen for typing and showing values. Copy in the Show Value window puts the value on the
  clipboard and clears it 30 seconds later.
- Makes no network connections.

## Limits

- Masking replaces a value where it appears as saved, escaped for XML or JSON, URL-encoded or in base64. A command
  that changes a value some other way (splits it, reverses it, hashes it) prints something the masker doesn't
  recognise. Values shorter than 6 characters are not masked.
- The protection is for values at rest and in the chat. A program you run as yourself can ask the operating system
  for the key, as with any password manager that unlocks with your login.
- A program that insists on a console window for its password can't be given one by CC Secrets.
- Key files such as keystores and certificates are not stored, only their passwords.
- If `master.key` is deleted, the saved values can't be read again. CC Secrets then refuses to make a new key until
  those secrets are removed, so a new key never hides that they are lost.
- The secrets stay on this computer. There is no sync, and a store copied to another computer can't be opened
  there.

## Development

```
npm test
npm run package
```

`npm test` runs the tests with Node's own test runner; they use a throwaway store and made-up values. `npm run
package` checks the versions match and writes `CCSecrets_v<version>.zip` and its SHA-256 beside this folder.

## Licence

Apache License 2.0 with the Commons Clause. You may use, change and share CC Secrets free of charge, but you may
not sell it. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
