// CC Secrets panel: a pane that lists this chat's secret names in all three
// scopes (this chat, project, global) and adds, replaces, moves or removes
// one at a click. It never holds a value: a value is typed in the plugin's own
// window (scripts/lib/prompt.js), which hides the characters, and goes
// straight to the encrypted store. /secrets on its own opens the pane.
//
// Everything goes through the plugin's own command line (scripts/secrets.js),
// so the panel and /secrets always agree. Its calls pass --no-snapshot: Claude
// hasn't seen a change made here, so the check before the next message tells
// Claude (and the person) about it.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, PluginOptions, Register } from 'claude-code'

import type { SecretLevel, SecretScope, SecretsView } from '../types'

const PANE = 'cc-secrets'
const TITLE = 'CC Secrets'
// How often to look for changes made outside the panel.
const POLL_MS = 4000
// The value window closes itself after nine and a half minutes; Claude Code
// lets a panel wait ten minutes at most for a command, and refuses more.
const WINDOW_MS = 10 * 60 * 1000

const view = atom({ plugin: 'cc-secrets', key: 'view' } as const, null)
const problem = atom({ plugin: 'cc-secrets', key: 'problem' } as const, null)
const confirm = atom({ plugin: 'cc-secrets', key: 'confirm' } as const, null)
const added = atom({ plugin: 'cc-secrets', key: 'added' } as const, 0)

const SCOPE_NAMES: Record<SecretScope, string> = {
  chat: 'This Chat',
  project: 'Project',
  global: 'Global',
}

// The value of a secret's "Move" list before anything is picked.
const CHOOSE = 'choose'

// Claude Code 2.1.299 added Text's `weight`, `size` and `tabular` and Box's
// named spacing steps, and deprecated `bold`. An older Claude Code refuses a
// drawing with props it doesn't know, so the panel draws the old way there.
function textStylesFor(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split(/[.-]/).map(Number)
  return major !== 2 ? major > 2 : minor !== 1 ? minor > 1 : patch >= 299
}

function looks(modern: boolean) {
  const border = { borderStyle: 'round', borderDimColor: true } as const
  return modern
    ? {
        heading: { size: 'heading', weight: 'semibold' },
        name: { weight: 'semibold', tabular: true },
        gap: 'md',
        rowGap: 'sm',
        card: { ...border, paddingX: 'sm' },
        cardGap: 'xs',
        error: 'error',
      } as const
    : { heading: { bold: true }, name: { bold: true }, gap: 1, rowGap: 1, card: { ...border, paddingX: 1 }, cardGap: 0, error: 'red' } as const
}

// The plugin's "Node.js path" option: the program itself or the folder it's
// in. Empty means the node on PATH.
async function nodeBin($: EngineInterface, options: PluginOptions): Promise<string> {
  const set = typeof options.node_path === 'string' ? options.node_path.trim() : ''
  if (!set) return 'node'
  try {
    if ((await $.fs.stat(set)).kind === 'dir') {
      for (const name of ['node.exe', 'node']) {
        const candidate = `${set}/${name}`
        try {
          if ((await $.fs.stat(candidate)).kind === 'file') return candidate
        } catch {
          // try the next name
        }
      }
    }
  } catch {
    // Not there: running it says so.
  }
  return set
}

async function runSecrets($: EngineInterface, options: PluginOptions, args: readonly string[], timeoutMs = 15000) {
  const [node, root, session] = await Promise.all([nodeBin($, options), $.session.root(), $.session.id()])
  const argv = [node, `${$.plugin.root}/scripts/secrets.js`, '--root', root, '--session', session, ...args, '--no-snapshot']
  return $.process.run(argv, { timeoutMs })
}

async function refresh($: EngineInterface, options: PluginOptions): Promise<void> {
  try {
    const ran = await runSecrets($, options, ['list', '--json'])
    if (ran.exitCode !== 0) throw new Error(ran.stderr.trim() || `secrets.js exited ${ran.exitCode}`)
    const data = JSON.parse(ran.stdout) as SecretsView
    await update($, view, () => data)
    await update($, problem, () => null)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await update($, problem, () => message)
  }
}

// One stamp for every file the panel depends on, so a change to any of them
// shows up.
async function stampOf($: EngineInterface, files: readonly string[]): Promise<string> {
  const parts = await Promise.all(
    files.map(async file => {
      try {
        const stat = await $.fs.stat(file)
        return `${stat.mtimeMs}:${stat.size}`
      } catch {
        return 'none'
      }
    }),
  )
  return parts.join('|')
}

// Runs one change, toasts what the command line said about it, and redraws.
async function change($: EngineInterface, options: PluginOptions, args: readonly string[], timeoutMs?: number) {
  let ran
  try {
    ran = await runSecrets($, options, args, timeoutMs)
  } catch (err) {
    // The command couldn't start, or ran past its time: say so.
    $.ui.toast(`CC Secrets couldn't run that: ${err instanceof Error ? err.message : String(err)}`)
    await update($, confirm, () => null)
    return false
  }
  const said = (ran.exitCode === 0 ? ran.stdout : ran.stderr).trim().replace(/^Error: /, '')
  if (said) $.ui.toast(said.split('\n')[0] ?? said)
  await update($, confirm, () => null)
  await refresh($, options)
  return ran.exitCode === 0
}

// Opens the value window for a name. The window also offers the scope, so
// `scope` is only where it starts.
async function ask($: EngineInterface, options: PluginOptions, name: string, scope: SecretScope) {
  const wanted = name.trim()
  if (!wanted) return
  $.ui.toast(`Type the value for ${wanted} in the CC Secrets window.`)
  if (await change($, options, ['request', wanted, '--scope', scope], WINDOW_MS)) await update($, added, n => n + 1)
}

// Remove takes two presses: the first arms it, the second removes.
async function remove($: EngineInterface, options: PluginOptions, scope: SecretScope, name: string) {
  const id = `${scope}:${name}`
  if ((await read($, confirm)) !== id) {
    await update($, confirm, () => id)
    return
  }
  await change($, options, ['remove', name, '--scope', scope])
}

async function move($: EngineInterface, options: PluginOptions, from: SecretScope, name: string, to: string) {
  if (to === CHOOSE) return
  await change($, options, ['move', name, '--from', from, '--to', to])
}

function heading(level: SecretLevel, data: SecretsView): string {
  if (level.scope === 'project') {
    const kind = data.project.kind === 'group' ? 'sidebar group' : 'folder'
    return `Project · ${data.project.name} (${kind})`
  }
  if (level.scope === 'chat') return data.chatTitle ? `This Chat · ${data.chatTitle}` : 'This Chat'
  return 'Global · Every Chat'
}

// /secrets typed on its own, by its bare name or as the plugin's own.
function opensPanel(command: string, args: string): boolean {
  return (command === 'secrets' || command === 'cc-secrets:secrets') && args.trim() === ''
}

export const register: Register = (on, options) => {
  let lastStamp = ''
  let isChecking = false
  // Whether this Claude Code has 2.1.299's text styles. Until session start
  // finds out, draw what every version accepts.
  let modern = false

  on('session.start', async ($, e, next) => {
    try {
      modern = textStylesFor((await $.session.version()).version)
    } catch {
      // Unknown version: keep the styles every version accepts.
    }
    await update($, confirm, () => null)
    // An early build showed a count in the status bar; clear it where it's still showing.
    $.ui.status(undefined)
    await refresh($, options)
    lastStamp = await stampOf($, (await read($, view))?.watch ?? [])
    $.clock.every(POLL_MS, () => {
      if (isChecking) return
      isChecking = true
      void (async () => {
        try {
          const stamp = await stampOf($, (await read($, view))?.watch ?? [])
          if (stamp !== lastStamp) {
            await refresh($, options)
            lastStamp = await stampOf($, (await read($, view))?.watch ?? [])
          }
        } finally {
          isChecking = false
        }
      })()
    })
    return next(e)
  })

  // /secrets typed on its own opens the panel, answered here without Claude.
  // With anything after it (/secrets list, /secrets request ...), and wherever
  // the panel isn't running, the /secrets skill goes to Claude as before.
  on('command.run', async ($, e, next) => {
    if (!opensPanel(e.command, e.args)) return next(e)
    await refresh($, options)
    await $.ui.open({ id: PANE, title: TITLE })
    return { text: 'CC Secrets panel opened.' }
  })

  // Claude may have asked for or removed a secret during its turn. Subagents'
  // turns end here too (they have an agentId); only the main one matters.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) await refresh($, options)
    return done
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
    const data = await read($, view)
    const trouble = await read($, problem)
    const armed = await read($, confirm)
    const round = await read($, added)
    const look = looks(modern)

    if (!data) {
      return (
        <Box flexDirection="column">
          <Text dimColor>{trouble ? "Couldn't read the secrets." : 'Loading the secrets…'}</Text>
          {trouble && <Text color={look.error}>{trouble}</Text>}
          {trouble && <Text dimColor>Check the plugin's Node.js path: claude plugin configure cc-secrets@cc-secrets</Text>}
          <Button key="refresh" label="Try Again" onPress={() => void refresh($, options)} />
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={look.gap}>
        {data.levels.map(level => (
          <Box key={`level-${level.scope}`} flexDirection="column" gap={look.cardGap}>
            <Text {...look.heading}>{heading(level, data)}</Text>
            {level.secrets.length === 0 && <Text dimColor>  No secrets yet.</Text>}
            {level.secrets.map(secret => {
              const id = `${level.scope}:${secret.name}`
              return (
                <Box key={`row-${id}`} flexDirection="column" {...look.card}>
                  <Box flexDirection="row" gap={look.rowGap}>
                    <Text dimColor={secret.shadowed}>{secret.shadowed ? '○' : '●'}</Text>
                    <Box flexGrow={1} flexShrink={1}>
                      <Text {...look.name} dimColor={secret.shadowed}>
                        {secret.name}
                      </Text>
                    </Box>
                  </Box>
                  {secret.shadowed && <Text dimColor>Not in use here: a more specific scope has this name.</Text>}
                  <Box flexDirection="row" gap={look.rowGap}>
                    <Button key={`replace-${id}`} label="Replace Value" onPress={() => void ask($, options, secret.name, level.scope)} />
                    <Button
                      key={`show-${id}`}
                      label="Show Value"
                      onPress={() => void change($, options, ['show', secret.name, '--scope', level.scope], WINDOW_MS)}
                    />
                    <Select
                      key={`move-${id}`}
                      value={CHOOSE}
                      options={[
                        { value: CHOOSE, label: 'Move' },
                        ...data.levels
                          .filter(other => other.scope !== level.scope)
                          .map(other => ({ value: other.scope, label: SCOPE_NAMES[other.scope] })),
                      ]}
                      onSelect={value => void move($, options, level.scope, secret.name, value)}
                    />
                    <Button
                      key={`remove-${id}`}
                      label={armed === id ? 'Confirm Remove' : 'Remove'}
                      onPress={() => void remove($, options, level.scope, secret.name)}
                    />
                  </Box>
                </Box>
              )
            })}
          </Box>
        ))}

        <Box key="add" flexDirection="column" gap={look.cardGap}>
          <Text {...look.heading}>Add a Secret</Text>
          <Input
            key={`new-name-${round}`}
            label="Name"
            placeholder="STRIPE_API_KEY"
            submitLabel="Add"
            onSubmit={value => void ask($, options, value, 'project')}
          />
          <Text dimColor>Type a name and press Enter. A window opens for the value and for where to save it.</Text>
        </Box>

        <Text dimColor>
          The most specific scope wins: this chat › project › global. Values are never shown here; commands Claude runs
          get them as environment variables.
        </Text>
        {data.notices.map((notice, index) => (
          <Text key={`notice-${index}`} dimColor>
            Note: {notice}
          </Text>
        ))}
        {trouble && <Text color={look.error}>Couldn't refresh: {trouble}</Text>}
        <Box flexDirection="row" gap={look.rowGap}>
          <Button key="refresh" label="Refresh" onPress={() => void refresh($, options)} />
        </Box>
      </Box>
    )
  })
}
