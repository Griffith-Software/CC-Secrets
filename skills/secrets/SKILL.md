---
name: secrets
description: Use the user's saved secrets (CC Secrets plugin; typed on its own, /secrets opens the CC Secrets panel) - API keys, tokens and passwords that are encrypted on this computer and that you never see. Use when a command needs an API key, token or password, when a script or tool stops to ask for a password (signing keys, keystores, deploy tokens), when the user says "save a secret", "add an API key", "I need to give you a key/password", "make a password for this", or asks to list, request, generate, show, remove, move or import secrets, or to bring a .env file into CC Secrets.
argument-hint: "[list | request NAME | generate NAME | show NAME | remove NAME | move NAME --to chat|project|global | import FILE | run -- <command>]"
---

# CC Secrets

The user's secrets are encrypted on this computer, outside every project folder. You are given the **names** only.
A value reaches a command as an environment variable; it never goes through the chat.

| Scope | Applies to |
| --- | --- |
| chat (wins a name clash) | this chat only |
| project | every chat in this project: its desktop sidebar group, or the folder for a chat in no group |
| global | every chat |

When two scopes hold the same name, the most specific one is used: chat, then project, then global.

## Rules that always apply

- Never print, echo or log a value. Never write one into a file, a command line, a commit or the chat.
- Never ask the user to paste a secret into the chat, and never accept one pasted there as the way to save it: if
  they paste one anyway, say it's now in the chat's history, suggest they replace that key at the service it came
  from, and save the new one with `request`.
- Never read the store's files (`~/.claude/cc-secrets/`) or try to decrypt them yourself.
- Don't work around the masking (encoding, splitting or reversing a value so it gets through).

## Running the tool

The "CC Secrets" context gives the full command line for this chat. It looks like this:

```
"<node>" "<plugin>/scripts/secrets.js" --root "<folder>" --session <session-id> <command> ...
```

If that context is missing, use
`node "${CLAUDE_PLUGIN_ROOT}/scripts/secrets.js" --root "${CLAUDE_PROJECT_DIR}" --session ${CLAUDE_SESSION_ID}`.
In PowerShell, start the command line with `& `.

## Commands

| The user says, or you need | Command |
| --- | --- |
| "what secrets do I have?", `/secrets list` | `list` |
| a command needs a secret | `run --shell bash -- <command>` (Bash tool) or `run --shell powershell -- <command>` (PowerShell tool) |
| a secret that isn't saved yet; "save my Stripe key" | `request NAME --scope project` |
| a new password must be chosen (keystore, database, admin account) | `generate NAME` |
| "show me that password", "I need to back it up" | `show NAME` |
| "delete NAME" | `remove NAME` |
| "make NAME global", "use it in every chat" | `move NAME --to global` |
| "bring my .env into CC Secrets" | `import <file> --scope project` |

Names are environment variable names: letters, digits and underscores, like `STRIPE_API_KEY`. Pick the name the
tool or code already reads, so nothing else has to change. `--scope` is `chat`, `project` (the default) or `global`.
`remove`, `move` and `show` need `--scope` (or `--from`) only when more than one scope has the name.

### request

Opens a small window on the user's screen with the name, a hidden field for the value and a list for where to save
it. It waits up to 9.5 minutes, so run it with a 10-minute timeout (600000 ms), and tell the user first that a window is opening
and what to put in it (where the key comes from, if you know). You get back one line: saved, or nothing entered.
If nothing was entered, ask whether they want to try again; don't loop.

### generate

Makes a random password (32 letters and digits; `--length N` for 12 to 128) and saves it without showing it to
anyone. It refuses when the name is already saved, because the old value may be the only key to something. After
generating a password the user must be able to recover later (a signing keystore's, for example), tell them they can
see and copy it with `/secrets` then **Show Value**, or offer to run `show NAME`.

### show

Opens a window that shows the value to the user, with a Copy button (the clipboard is cleared after 30 seconds).
Nothing is printed, so you still don't see it.

### import

Reads `NAME=value` lines from a .env file and saves each one. It prints names only. Afterwards, remind the user the
file still holds the values in plain text and ask whether to delete it; don't delete it yourself unasked.

## Running a command with secrets

Your ordinary commands don't have the secrets (unless the context says they are loaded into every command). Pass the
command through `run`:

```bash
<command line> run --shell bash -- npx wrangler deploy
```

For a command with quotes, `$`, pipes or several lines, give it on standard input so the outer shell doesn't touch
it:

```bash
<command line> run --shell bash --stdin <<'CMD'
curl -sS -H "Authorization: Bearer $STRIPE_API_KEY" https://api.stripe.com/v1/balance
CMD
```

In PowerShell, pipe a single-quoted here-string to it instead:

```powershell
@'
Invoke-RestMethod -Headers @{ Authorization = "Bearer $env:STRIPE_API_KEY" } https://api.stripe.com/v1/balance
'@ | & <command line> run --shell powershell --stdin
```

Inside the command a secret is `$NAME` (Bash), `$env:NAME` (PowerShell) or `process.env.NAME` / `os.environ["NAME"]`
in code. `run` exits with the command's own exit code. Any value in its output, on success or failure, reaches you as
`[NAME]`, and so does a value in any other tool's output (a file you read); values shorter than 6 characters are not
masked.

## When a script or tool asks for a password

Don't give the step to the user to run by hand. Do this instead:

1. Save the password as a secret: `request NAME` for one the user already has, `generate NAME` for a new one.
2. Give it to the tool through `run`, by environment variable where the tool has a way:
   - `keytool` and `jarsigner`: `-storepass:env NAME -keypass:env NAME`
   - Gradle signing: read `System.getenv("NAME")` in the build file
   - Bubblewrap: `BUBBLEWRAP_KEYSTORE_PASSWORD` and `BUBBLEWRAP_KEY_PASSWORD`
   - a PowerShell script that calls `Read-Host`: change it to use `$env:NAME` when it is set, and prompt only when
     it isn't
3. For a program that only reads the password from standard input, add `--input NAME` (several names, comma
   separated, are sent one per line in that order).

A program that insists on a real console window for its password can't be fed this way; say so and give the user
that one command to run.

Key files themselves (keystores, certificates) are not stored by CC Secrets. Keep them outside the project folder
and save only their passwords here.

## After a change

Show the user the tool's confirmation line as printed, for example `Saved STRIPE_API_KEY in project "My App".`
Typed on its own, `/secrets` opens the CC Secrets panel and doesn't reach you. If it reaches you with no arguments
anyway, run `list` and show the result.

## The user's request

$ARGUMENTS
