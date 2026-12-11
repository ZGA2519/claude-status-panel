import { atom, read, update } from 'claude-code'
import type { EngineInterface, McpToolResult, Register } from 'claude-code'

import type { Account, BgTask, Call, FornixMemory, FornixSearch, FornixServer, HistoryEntry, MascotAssets, Prompt, SessionSummary, Stats, Tab, Usage } from '../types'
import {
  accountLines,
  accountOf,
  cleanCommit,
  commitPrompt,
  contextLine,
  describe,
  diffBody,
  FAILED_FILTER,
  clip,
  fmtDur,
  fmtNum,
  gitPath,
  gitStatusOf,
  historyEntryOf,
  limitLabel,
  matches,
  mcpRows,
  prettyTool,
  rel,
  sessionMarkdown,
  stashesOf,
  syncModeOf,
  taskNotificationOf,
  untrackedDiff,
} from './format'
import { emojiOf, iconFor, svgOf } from './icons'
import type { IconKey } from './icons'
import { BUILD_MASCOT_PY } from './build-mascot-script'
import { DEFAULT_MASCOT, mascot, mascotText } from './mascot'

const PANE = 'status-panel'
const KEEP = 50
const NO_STATS: Stats = { calls: 0, failed: 0, ms: 0, adds: 0, dels: 0, subagent: 0, byTool: {}, tokensIn: 0, tokensOut: 0, startedAt: 0 }

const calls = atom({ plugin: 'status-panel', key: 'calls' } as const, [])
const pinned = atom({ plugin: 'status-panel', key: 'pinned' } as const, [])
const working = atom({ plugin: 'status-panel', key: 'isWorking' } as const, false)
const stats = atom({ plugin: 'status-panel', key: 'stats' } as const, NO_STATS)
const query = atom({ plugin: 'status-panel', key: 'query' } as const, '') // the applied filter
const draft = atom({ plugin: 'status-panel', key: 'draft' } as const, '') // what the search box holds
const limit = atom({ plugin: 'status-panel', key: 'limit' } as const, 1) // prompts shown; "Load more" adds one
const prompts = atom({ plugin: 'status-panel', key: 'prompts' } as const, [])
const currentPrompt = atom({ plugin: 'status-panel', key: 'currentPrompt' } as const, '')
const tab = atom({ plugin: 'status-panel', key: 'tab' } as const, 'summary')
const NO_SUMMARY: SessionSummary = { text: '', prompt: 0, updatedAt: 0, isUpdating: false }
const summary = atom({ plugin: 'status-panel', key: 'summary' } as const, NO_SUMMARY)
const mascotRev = atom({ plugin: 'status-panel', key: 'mascotRev' } as const, 0) // bumped when the mascot changes
const beat = atom({ plugin: 'status-panel', key: 'beat' } as const, 0) // the CLI mascot's frame; only the CLI view reads it
const fornix = atom({ plugin: 'status-panel', key: 'fornixServers' } as const, [])
const fornixSearch = atom({ plugin: 'status-panel', key: 'fornixSearch' } as const, {})
const account = atom({ plugin: 'status-panel', key: 'account' } as const, null)
const usage = atom({ plugin: 'status-panel', key: 'usage' } as const, null)
const git = atom({ plugin: 'status-panel', key: 'git' } as const, null)
const waiting = atom({ plugin: 'status-panel', key: 'waiting' } as const, null)
const gitDiffs = atom({ plugin: 'status-panel', key: 'gitDiffs' } as const, {})
const contextParts = atom({ plugin: 'status-panel', key: 'contextParts' } as const, null)
const history = atom({ plugin: 'status-panel', key: 'history' } as const, [])
const commitDraft = atom({ plugin: 'status-panel', key: 'commitDraft' } as const, null)
const snippets = atom({ plugin: 'status-panel', key: 'snippets' } as const, [])
const isCompact = atom({ plugin: 'status-panel', key: 'isCompact' } as const, false)
const tasks = atom({ plugin: 'status-panel', key: 'tasks' } as const, [])
const gitMore = atom({ plugin: 'status-panel', key: 'gitMore' } as const, null)
const gitOut = atom({ plugin: 'status-panel', key: 'gitOut' } as const, null)
const armed = atom({ plugin: 'status-panel', key: 'armed' } as const, null)

const TINT = { running: 'warning', done: 'success', error: 'error' } as const
const BADGE = { running: '● RUNNING', done: '✓ DONE', error: '✕ FAILED' } as const
// fornix servers: `fornix` for a repo of its own, `fornix-<repo>` per repo in a folder over several
const FORNIX_NAME = /^fornix(?:-[\w.-]+)?$/
const FORNIX_TOOL = /^mcp__(fornix(?:-[\w.-]+)?)__(\w+)$/
// tools that can change what git sees; each re-reads the Git line after it runs
const GIT_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash'])
// ponytail: one fixed threshold; make it a userConfig option if a minute is wrong for someone
const LONG_TURN_MS = 60_000
const CONTEXT_WARN = 80 // percent of the window from which the meter turns red and offers Compact
const WAIT_NOTIFY_MS = 30_000 // how long the session waits on the person before a notification says so
const LIMIT_ALERTS = [95, 80] as const // percent of a plan limit at which one notification goes out, each once per window
const HISTORY_KEEP = 20 // past sessions the History tab keeps, across folders
const SNIPPETS_KEEP = 30 // saved prompts per folder
const TASKS_KEEP = 50 // subagents and background commands the Agents tab keeps
const ENDED = new Set<BgTask['status']>(['completed', 'failed', 'killed'])
const COMMIT_SYSTEM =
  'You write git commit messages in Conventional Commits form: a subject line under 72 characters, ' +
  '`type(scope): summary` in the imperative, then a blank line and 2 to 5 short bullets on what changed and why. ' +
  'Reply with the message alone: no code fence, no preamble.'
const WAIT_NOTE: Record<string, string> = {
  'permission prompt': 'Claude needs your approval to go on',
  'input needed': 'Claude is waiting for your answer',
  'dialog open': 'Claude has a dialog open for you',
}
// accounts billed per token, where the cost estimate means something; a subscription's usage costs nothing extra
const PAYG = new Set(['api_key', 'api_key_helper', 'third_party'])

// CLI mascot: the render hook says whether the text mascot is on screen and whether to dance; a timer steps the beat.
let isTextMascotShown = false
let isDancing = false
// Summary: turn.complete marks it due; a session.start timer writes it, so no prompt waits on the model.
// A prompt's transcript row and its turn.start can come in either order: whichever is first waits for the other.
let pendingRow = ''
let rowlessPrompt = ''
const setPromptRow = (id: string, rowId: string) => (list: Prompt[]) => list.map(p => (p.id === id ? { ...p, rowId } : p))

let isSummaryDue = false
let isSummarizing = false
let lastAnswer = ''
const SUMMARY_SYSTEM =
  'You keep a brief running summary of a Claude Code session for a side panel. Reply in Markdown: one bold headline line, ' +
  'then 3 to 6 short bullets covering what has been done so far and where things stand now (next step or open question). ' +
  'Under 120 words, plain wording, no preamble, no closing remarks.'

/** Every fornix server of the working directory's .mcp.json, with its store folder (`--directory`). */
async function fornixConfigured($: EngineInterface): Promise<{ name: string; dir?: string }[]> {
  // ponytail: the folder's .mcp.json only; a server added in another scope shows up once its tools are called
  const doc = await $.fs.read('.mcp.json').then(t => JSON.parse(String(t)), () => ({}))
  return Object.entries((doc?.mcpServers ?? {}) as Record<string, { args?: unknown }>)
    .filter(([name]) => FORNIX_NAME.test(name))
    .map(([name, v]) => {
      const args = Array.isArray(v?.args) ? v.args.map(String) : []
      const i = args.indexOf('--directory')
      return { name, dir: i >= 0 ? args[i + 1] : undefined }
    })
}

const errText = (err: unknown) => String(err instanceof Error ? err.message : err).slice(0, 300)
const failed = (r: McpToolResult) => new Error(r.content.map(b => b.text ?? '').join(' ') || 'the server reported an error')
const memoryOf = (r: any): FornixMemory => ({
  id: String(r.id),
  ts: String(r.ts ?? ''),
  text: String(r.text ?? '').slice(0, 400),
  tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
  score: typeof r.score === 'number' ? r.score : undefined,
})
const memoriesOf = (r: McpToolResult) => mcpRows(r).filter(m => m?.id !== undefined).map(memoryOf)

type SyncMode = NonNullable<FornixServer['sync']>

/** A store folder as an absolute path, without a trailing slash. */
const storePath = (dir: string, cwd: string) => (dir.startsWith('/') ? dir : `${cwd}/${dir}`).replace(/\/+$/, '').replace(/\/\.\//g, '/')

/** Ask one fornix server for its scopes and newest memories, and read the sync flag in its store folder. */
async function probe($: EngineInterface, name: string, dir: string | undefined, at: number): Promise<FornixServer> {
  const sync: FornixServer['sync'] = dir === undefined ? undefined : await $.fs.read(`${dir}/.sync-on`).then(syncModeOf, () => 'off')
  const cwd = (await $.session.cwd()).replace(/\/+$/, '')
  // ponytail: fornix's hook logs only $CLAUDE_PROJECT_DIR/.fornix; a fornix-<repo> store under a folder over several syncs detail as full
  const logsDetail = dir === undefined ? undefined : storePath(dir, cwd) === `${cwd}/.fornix`
  const base = { name, dir, sync, logsDetail, checkedAt: at, recalled: 0, written: 0 }
  try {
    const [sc, sel] = await Promise.all([$.mcp.call(name, 'scopes'), $.mcp.call(name, 'select', { query: '', k: 5 })])
    if (sc.isError || sel.isError) throw failed(sc.isError ? sc : sel)
    const scopes = mcpRows(sc)
      .filter(r => typeof r?.scope === 'string')
      .map(r => ({ scope: r.scope, count: Number(r.count) || 0, tags: r.tags ?? {} }))
    return { ...base, state: 'ok', scopes, recent: memoriesOf(sel) }
  } catch (err) {
    return { ...base, state: 'down', error: errText(err), scopes: [], recent: [] }
  }
}

/** Search one server's memories; an empty query clears the search and its card shows the newest again. */
async function searchFornix($: EngineInterface, name: string, query: string): Promise<void> {
  const q = query.trim()
  const put = (found: FornixSearch | undefined) =>
    update($, fornixSearch, ({ [name]: _, ...rest }): Record<string, FornixSearch> => (found ? { ...rest, [name]: found } : rest))
  if (!q) return void (await put(undefined))
  try {
    const r = await $.mcp.call(name, 'select', { query: q, k: 8 })
    if (r.isError) throw failed(r)
    await put({ query: q, hits: memoriesOf(r) })
  } catch (err) {
    await put({ query: q, hits: [], error: errText(err) })
  }
}

/** Flip a server's sync: the `.sync-on` flag fornix's prompt hook reads, written or removed in its store folder. */
async function setSync($: EngineInterface, sv: FornixServer, mode: SyncMode): Promise<void> {
  if (sv.dir === undefined) return
  const flag = `${storePath(sv.dir, await $.session.cwd())}/.sync-on`
  try {
    if (mode !== 'off') await $.fs.write(flag, `${mode}\n`)
    else {
      // ponytail: $.fs has no delete; rm -f is the flag's whole removal
      const r = await $.process.run(['rm', '-f', flag])
      if (r.exitCode !== 0) throw new Error(r.stderr.trim() || `rm exited ${r.exitCode}`)
    }
  } catch (err) {
    return void $.ui.toast(`Could not change sync for ${sv.name}: ${errText(err)}`)
  }
  await update($, fornix, list => list.map(s => (s.name === sv.name ? { ...s, sync: mode } : s)))
  const on = {
    full: 'on',
    readonly: 'on, read-only',
    detail: sv.logsDetail
      ? 'on in detail mode, logging every prompt and tool call to the detail scope,'
      : 'on in detail mode, which logs only a repo opened on its own: this one syncs as Full with no log,',
  }
  void $.ui.toast(
    mode !== 'off'
      ? `${sv.name}: sync ${on[mode]} from the next prompt`
      : sv.sync === 'full' || sv.sync === 'detail'
        ? `${sv.name}: sync off. Nothing was flushed: /context-stop-sync stores what is left first`
        : `${sv.name}: sync off`,
  )
}

/** Set fornix up in the working directory, then re-read .mcp.json: `uvx fornix setup -y` for one repo,
 * `.fornix/setup.sh --set-root` for a folder over several. */
let isIniting = false
async function initFornix($: EngineInterface, script: string): Promise<void> {
  if (isIniting) return
  isIniting = true
  try {
    const [cwd, home] = await Promise.all([$.session.cwd(), $.env.get('HOME')])
    // ponytail: uv's usual install spots; a uvx elsewhere needs PATH set where Claude Code starts
    const env = { HOME: home ?? '', PATH: `${home}/.local/bin:${home}/.cargo/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin` }
    void $.ui.toast('Setting up fornix…')
    const r = await $.process
      .run(['sh', '-c', `cd "$1" && ${script}`, 'sh', cwd], { env, timeoutMs: 300_000 })
      .catch(err => ({ exitCode: 1, stdout: '', stderr: errText(err) }))
    if (r.exitCode !== 0) return void $.ui.toast(`Could not set up fornix: ${r.stderr.trim().split('\n').pop() || `exited ${r.exitCode}`}`)
    void $.ui.toast('fornix is set up: restart Claude Code and approve its MCP server')
    await checkFornix($)
  } finally {
    isIniting = false
  }
}

async function readAccount($: EngineInterface): Promise<void> {
  const at = await $.clock.now()
  // it prints its JSON whether or not it exits 0 (signed out exits 1)
  const ran = await $.process.run(['claude', 'auth', 'status', '--json'], { timeoutMs: 15_000 }).catch(() => undefined)
  let found: Account | undefined = ran ? accountOf(ran.stdout, at) : undefined
  if (!found || (found.method !== 'none' && !found.email)) {
    // ponytail: no `claude` on PATH (some desktop installs), or a token login that prints no email
    const [dir, home, key] = await Promise.all([$.env.get('CLAUDE_CONFIG_DIR'), $.env.get('HOME'), $.env.get('ANTHROPIC_API_KEY')])
    const login = await $.fs
      .read(`${dir ?? home ?? '~'}/.claude.json`)
      .then(t => JSON.parse(String(t))?.oauthAccount, () => undefined)
    const email = typeof login?.emailAddress === 'string' ? login.emailAddress : undefined
    const org = typeof login?.organizationName === 'string' ? login.organizationName : undefined
    found = found
      ? { ...found, email: found.email ?? email, org: found.org ?? org }
      : { method: key ? 'api_key' : login ? 'claude.ai' : 'none', keySource: key ? 'ANTHROPIC_API_KEY' : undefined, email, org, checkedAt: at }
  }
  await update($, account, () => found)
}

/** The working directory's `git status`; null outside a repo. A call while one runs makes that one read again. */
let gitRun: Promise<void> | undefined
let isGitStale = false
const checkGit = ($: EngineInterface): Promise<void> => {
  isGitStale = true
  return (gitRun ??= (async () => {
    while (isGitStale) {
      isGitStale = false
      const r = await $.process.run(['git', 'status', '--porcelain=v1', '-b'], { timeoutMs: 10_000 }).catch(() => undefined)
      const found = r?.exitCode === 0 ? gitStatusOf(r.stdout) : null
      await update($, git, () => found)
      // an open diff follows the file: re-read while it is still listed
      const open = new Set((await read($, pinned)).filter(id => id.startsWith('git-diff:')).map(id => id.slice(9)))
      for (const f of found?.files ?? []) if (open.has(f.path)) await loadDiff($, f)
    }
  })().finally(() => (gitRun = undefined)))
}

/** One changed file's diff against HEAD; a new, untracked file shows every line added. */
async function loadDiff($: EngineInterface, f: { code: string; path: string }): Promise<void> {
  const path = gitPath(f.path)
  let text: string
  if (f.code === '??') {
    text = await $.fs.read(path).then(t => untrackedDiff(String(t)), () => '(a new folder, or a file that cannot be read)')
  } else {
    const r = await $.process
      .run(['git', 'diff', 'HEAD', '--', path], { timeoutMs: 10_000 })
      .catch(err => ({ exitCode: 1, stdout: '', stderr: errText(err) }))
    text = r.exitCode !== 0 ? r.stderr.trim() || `git diff exited ${r.exitCode}` : diffBody(r.stdout) || '(no text changes: a mode change or a binary file)'
  }
  await update($, gitDiffs, d => ({ ...d, [f.path]: text }))
}

const usageOf = (
  context: { tokens?: number; window: number; percent?: number },
  limits: Usage['limits'],
  cost?: { usd: number; hasUnknownPrice?: true },
): Usage => ({
  tokens: context.tokens,
  window: context.window,
  percent: context.percent,
  limits: limits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
  cost: cost && { usd: cost.usd, hasUnknownPrice: cost.hasUnknownPrice },
})

/** "resets in 2h 30m", from a limit's ISO reset time; '' without one. */
const resetsIn = (resetsAt: string | undefined, now: number) =>
  resetsAt && Number.isFinite(Date.parse(resetsAt)) ? `resets in ${fmtDur(Math.max(0, Date.parse(resetsAt) - now))}` : ''

// ponytail: alert levels live in the module, so a plugin reload can repeat one alert; $.state if that annoys
const limitAlerted = new Map<string, number>()
let waitTimer: ReturnType<EngineInterface['clock']['after']> | undefined

/** Porcelain's X column: the file has changes in the index. */
const isStaged = (f: { code: string }) => !' ?'.includes(f.code[0] ?? ' ')

/** The Git tab's branches and stashes. */
async function loadGitMore($: EngineInterface): Promise<void> {
  const out = (argv: string[]) => $.process.run(argv, { timeoutMs: 10_000 }).then(r => (r.exitCode === 0 ? r.stdout : ''), () => '')
  const [branches, stashes, remotes] = await Promise.all([
    out(['git', 'branch', '--format=%(refname:short)']),
    out(['git', 'stash', 'list', '--format=%gd%x09%s']),
    out(['git', 'remote']),
  ])
  const names = (s: string) => s.split('\n').filter(Boolean)
  await update($, gitMore, () => ({ branches: names(branches), stashes: stashesOf(stashes), remotes: names(remotes) }))
}

/** One git command from the Git tab, one at a time: what it printed is shown, then the tree is read again. */
async function runGit($: EngineInterface, args: string[], stdin?: string): Promise<boolean> {
  if ((await read($, gitOut))?.isRunning) {
    void $.ui.toast('A git command is still running')
    return false
  }
  const cmd = ['git', ...args].join(' ')
  await update($, armed, () => null)
  await update($, gitOut, () => ({ cmd, text: '', isOk: true, isRunning: true }))
  // no terminal to ask for a password in: a push or pull that needs one fails rather than hangs
  const r = await $.process
    .run(['git', ...args], { stdin, timeoutMs: 600_000, env: { GIT_TERMINAL_PROMPT: '0' } })
    .catch(err => ({ exitCode: 1, stdout: '', stderr: errText(err) }))
  const text = clip([r.stdout.trim(), r.stderr.trim()].filter(Boolean).join('\n'))
  await update($, gitOut, () => ({ cmd, text, isOk: r.exitCode === 0, isRunning: false }))
  await Promise.all([checkGit($), loadGitMore($)])
  return r.exitCode === 0
}

/** A commit message for what ✓ Commit would take, drafted by Haiku from the diff and the session's summary. */
async function draftCommit($: EngineInterface): Promise<void> {
  if ((await read($, commitDraft))?.isDrafting) return
  await update($, commitDraft, () => ({ text: '', isDrafting: true }))
  try {
    const out = (argv: string[]) => $.process.run(argv, { timeoutMs: 15_000 }).then(r => (r.exitCode === 0 ? r.stdout : ''), () => '')
    const g = await read($, git)
    // what ✓ Commit takes: the staged changes when some are staged, else everything (new files too)
    const base = g?.files.some(isStaged) ? '--cached' : 'HEAD'
    const [stat, diff, sm, ps] = await Promise.all([out(['git', 'diff', '--stat', base]), out(['git', 'diff', base]), read($, summary), read($, prompts)])
    const untracked = base === 'HEAD' ? (g?.files ?? []).filter(f => f.code === '??').map(f => gitPath(f.path)) : []
    if (!diff.trim() && untracked.length === 0) throw new Error('nothing to commit')
    const prompt = commitPrompt({ summary: sm.text, prompt: ps.at(-1)?.text ?? '', stat, diff, untracked })
    const r = await $.model.complete({ model: 'haiku', system: COMMIT_SYSTEM, prompt, maxTokens: 400 })
    if (!r.isAnswered || !r.text.trim()) throw new Error(r.isAnswered ? 'empty reply' : r.reason)
    const text = cleanCommit(r.text)
    await update($, commitDraft, () => ({ text, isDrafting: false }))
    void $.ui.toast('Commit message drafted: read it over, then ✓ Commit')
  } catch (err) {
    await update($, commitDraft, () => ({ text: '', isDrafting: false, error: errText(err) }))
  }
}

/** This folder's saved prompts: read from $.store, changed by `fn` and written back when `fn` is given. */
async function editSnippets($: EngineInterface, fn?: (list: string[]) => string[]): Promise<void> {
  const key = `snippets:${await $.session.cwd()}`
  // the stored list, not the atom: another window on this folder may have saved since
  const saved = await $.store.get(key)
  const was = Array.isArray(saved) ? saved.filter((x): x is string => typeof x === 'string') : []
  const list = fn ? fn(was).slice(0, SNIPPETS_KEEP) : was
  if (fn) await $.store.set(key, list)
  await update($, snippets, () => list)
}

/** Add or change one task of the Agents tab; `fn` gets the task as kept (undefined when new) and returns it, or undefined to leave it. */
const putTask = ($: EngineInterface, id: string, fn: (t: BgTask | undefined) => BgTask | undefined) =>
  update($, tasks, list => {
    const was = list.find(t => t.id === id)
    const next = fn(was)
    if (!next) return list
    return was ? list.map(t => (t.id === id ? next : t)) : [next, ...list].slice(0, TASKS_KEEP)
  })

/** How a task ended, from a notification's status word or a turn's end. */
const endedAs = (status: string): BgTask['status'] => (status === 'failed' || status === 'killed' ? status : 'completed')

/** The engine's own view of the session's agents: status, progress, tokens, model; agents the panel did not see start are added. */
async function refreshAgents($: EngineInterface): Promise<void> {
  const [found, now] = await Promise.all([$.agent.list(), $.clock.now()])
  for (const a of found) {
    await putTask($, a.id, was => ({
      id: a.id,
      kind: 'agent',
      title: was?.title || a.description || a.name || a.type,
      type: a.type,
      status: a.status,
      isBackground: was?.isBackground ?? false,
      startedAt: was?.startedAt ?? a.startTime,
      endedAt: ENDED.has(a.status) ? (was?.endedAt ?? now) : undefined,
      label: a.label && a.label !== a.description ? a.label : was?.label,
      tokens: a.tokenCount,
      model: a.model ?? was?.model,
      parentId: a.parentId,
    }))
  }
}

// a task's notification starts a turn of its own once the session is idle: that turn is no prompt of the person's
let isNotificationTurn = false

/** Save this session to the History tab: a light entry in the shared list, its Markdown report beside it. */
async function saveHistory($: EngineInterface): Promise<void> {
  const [id, cwd, ps, sm, st, all, u, g, at] = await Promise.all([
    $.session.id(),
    $.session.cwd(),
    read($, prompts),
    read($, summary),
    read($, stats),
    read($, calls),
    read($, usage),
    read($, git),
    $.clock.now(),
  ])
  if (!ps.length) return
  const where = cwd.replace(/^\/(Users|home)\/[^/]+/, '~')
  const model = await $.session.model()
  const report = sessionMarkdown({ where, model, summary: sm, stats: st, prompts: ps, calls: all, usage: u, git: g, now: at }).slice(0, 20_000)
  // read the stored list, not the atom: another session in another window may have saved since
  const saved = await $.store.get('history')
  const was = Array.isArray(saved) ? (saved as HistoryEntry[]) : []
  const list = [historyEntryOf({ id, cwd, prompts: ps, summary: sm, stats: st, now: at }), ...was.filter(x => x.id !== id)].slice(0, HISTORY_KEEP)
  await $.store.set(`report:${id}`, report)
  await $.store.set('history', list)
  for (const old of was) if (!list.some(x => x.id === old.id)) await $.store.delete(`report:${old.id}`)
  await update($, history, () => list)
}

/** Re-read every fornix server: the configured ones and any whose tools were called. One check at a time. */
let checking: Promise<void> | undefined
const checkFornix = ($: EngineInterface) => (checking ??= readFornix($).finally(() => (checking = undefined)))

async function readFornix($: EngineInterface): Promise<void> {
  const [found, seen, at] = await Promise.all([fornixConfigured($), read($, fornix), $.clock.now()])
  const list = [...found, ...seen.filter(s => !found.some(f => f.name === s.name))]
  const probed = await Promise.all(list.map(s => probe($, s.name, s.dir, at)))
  // the session's counts are tool.call's, and may have moved while the servers answered
  await update($, fornix, was => probed.map(p => ({ ...p, recalled: was.find(w => w.name === p.name)?.recalled ?? 0, written: was.find(w => w.name === p.name)?.written ?? 0 })))
}

/** One fornix tool call answered: count what it recalled or wrote on its server, listing the server if new. */
const tally = (name: string, recalled: number, written: number) => (list: FornixServer[]) => {
  const bump = (s: FornixServer) => ({ ...s, recalled: s.recalled + recalled, written: s.written + written })
  return list.some(s => s.name === name)
    ? list.map(s => (s.name === name ? bump(s) : s))
    : [...list, bump({ name, state: 'unknown', scopes: [], recent: [], checkedAt: 0, recalled: 0, written: 0 })]
}

async function summarize($: EngineInterface): Promise<void> {
  if (isSummarizing) return
  isSummarizing = true
  isSummaryDue = false
  try {
    await update($, summary, s => ({ ...s, isUpdating: true, error: undefined }))
    const [prev, ps, list] = await Promise.all([read($, summary), read($, prompts), read($, calls)])
    const p = ps[ps.length - 1]
    const tasks = (p ? list.filter(c => c.promptId === p.id) : list).slice(0, 25).reverse() // the newest 25, oldest first
    const steps = tasks.map(c => `${c.status === 'error' ? 'failed' : 'ok'}: ${prettyTool(c.tool)} ${c.summary}`.slice(0, 160)).join('\n')
    const prompt = [
      `Current summary:\n${prev.text || '(none yet: this is the first one)'}`,
      p ? `Latest prompt (#${p.n}): ${p.text}` : '',
      `Tool calls for it:\n${steps || '(none)'}`,
      `Claude's reply (may be cut):\n${lastAnswer.slice(0, 4000) || '(none)'}`,
      'Rewrite the summary so it covers the whole session so far.',
    ]
      .filter(Boolean)
      .join('\n\n')
    const r = await $.model.complete({ model: 'haiku', system: SUMMARY_SYSTEM, prompt, maxTokens: 400 })
    const at = await $.clock.now()
    if (r.isAnswered && r.text.trim()) {
      await update($, summary, () => ({ text: r.text.trim(), prompt: p?.n ?? 0, updatedAt: at, isUpdating: false }))
    } else {
      await update($, summary, s => ({ ...s, isUpdating: false, error: r.isAnswered ? 'empty reply' : r.reason }))
    }
  } catch (err) {
    await update($, summary, s => ({ ...s, isUpdating: false, error: String(err) })).catch(() => {})
  } finally {
    isSummarizing = false
    void saveHistory($).catch(() => {}) // after each summary, so the History entry carries the newest one
  }
}

// An uploaded mascot (kept in $.store across sessions); the built-in default, if any, when none.
let custom: MascotAssets | undefined
const isMascot = (v: unknown): v is MascotAssets =>
  typeof v === 'object' && v !== null && typeof (v as MascotAssets).gif === 'string' && Array.isArray((v as MascotAssets).raster?.frames)

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'status-panel', description: 'Open the status panel (cwd + recent tool calls)' })
    const now = await $.clock.now()
    const saved = await $.store.get('mascot')
    $.clock.every(2000, () => {
      if (isSummaryDue && !isSummarizing) void summarize($)
      // ponytail: one $.agent.list() every 2 s while an agent runs; slower if a session keeps dozens running
      void read($, tasks)
        .then(list => (list.some(t => t.kind === 'agent' && !ENDED.has(t.status)) ? refreshAgents($) : undefined))
        .catch(() => {})
    })
    custom = isMascot(saved) ? saved : undefined
    const compact = await $.store.get('compactHeader')
    await update($, isCompact, () => compact === true)
    await update($, stats, s => (s.startedAt ? s : { ...s, startedAt: now }))
    // ponytail: 4 redraws a second of the CLI pane while working, 2 GIF frames a step; lower if a slow terminal lags
    $.clock.every(250, () => {
      if (!isTextMascotShown || !isDancing) return
      void update($, beat, n => n + 2).catch(() => {})
    })
    void $.ui.open({ id: PANE, title: 'Status' })
    void checkFornix($)
    void readAccount($)
    void checkGit($)
    void $.session
      .usage()
      .then(u => update($, usage, () => usageOf(u.context, u.rateLimits, u.cost)))
      .catch(() => {})

    return next(e)
  })

  on('command.run', { command: 'status-panel' }, async $ => {
    await $.ui.open({ id: PANE, title: 'Status' })

    return {} // a panel needs no transcript line
  })

  on('turn.start', async ($, e, next) => {
    // a subagent's turn is not a prompt: it would steal currentPrompt and leave isWorking stuck on
    if (e.agentId !== undefined) {
      await putTask($, e.agentId, t => t && { ...t, status: 'running', endedAt: undefined }) // a teammate woken again
      return next(e)
    }
    await update($, working, () => true)
    const text = isNotificationTurn ? '' : e.text.trim()
    isNotificationTurn = false
    if (text) {
      const rowId = pendingRow || undefined
      rowlessPrompt = rowId ? '' : e.turnId
      pendingRow = ''
      await update($, prompts, list => [...list, { id: e.turnId, n: (list[list.length - 1]?.n ?? 0) + 1, text: text.slice(0, 300), rowId }].slice(-30))
      await update($, currentPrompt, () => e.turnId)
      await update($, limit, () => 1)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // remember the transcript row of each prompt typed in the main chat, so its Activity heading can scroll to it
  on('session.append', { door: 'prompt' }, async ($, e, next) => {
    if (e.agentId === undefined) {
      if (rowlessPrompt) {
        await update($, prompts, setPromptRow(rowlessPrompt, e.uuid))
        rowlessPrompt = ''
      } else pendingRow = e.uuid
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      const now = await $.clock.now()
      // a teammate's turn ends with it idle, waiting for a message; a subagent's run ends there
      await putTask($, e.agentId, t =>
        t && (t.type === 'teammate' ? { ...t, status: 'idle' } : { ...t, status: e.reason === 'error' ? 'failed' : e.isAborted ? 'killed' : 'completed', endedAt: now }),
      )
    }
    if (e.agentId === undefined) {
      await update($, working, () => false)
      lastAnswer = e.answer
      isSummaryDue = true
      void checkFornix($) // the turn may have flipped the sync flag
      void checkGit($)
      // a long turn tells someone who looked away; an interrupt needs no news, its person is here
      const ended = { answer: 'Done', error: 'Stopped on an error', refusal: 'Stopped: the model refused' } as const
      if (e.durationMs >= LONG_TURN_MS && e.reason !== 'aborted') {
        const p = (await read($, prompts)).at(-1)
        const text = `${ended[e.reason]} after ${fmtDur(e.durationMs)}${p ? ` · “${p.text.slice(0, 80).split('\n')[0]}”` : ''}`
        void $.ui.notify(text, { title: 'Claude', key: 'turn-done' }).catch(() => {})
      }
    }
    const u = e.usage
    if (u) {
      const tokensIn = u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens
      await update($, stats, s => ({ ...s, tokensIn: s.tokensIn + tokensIn, tokensOut: s.tokensOut + u.output_tokens }))
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const { tool, tool_use_id: id, agentId, requestMeta: _meta, ...input } = e
    const [cwd, t0, promptId] = await Promise.all([$.session.cwd(), $.clock.now(), read($, currentPrompt)])
    const name = String(tool)
    const call: Call = { id, tool: name, agentId, status: 'running', promptId: promptId || undefined, ...describe(name, input, undefined, cwd) }
    await update($, calls, list => [call, ...list].slice(0, KEEP))

    const res = await next(e)
    const isError = res.deny !== undefined || res.isError === true
    const ms = (await $.clock.now()) - t0
    const done: Call = { ...call, status: isError ? 'error' : 'done', ms, ...describe(name, input, res, cwd) }
    await update($, calls, list => list.map(c => (c.id === id ? { ...c, ...done } : c)))
    const [, server, op] = FORNIX_TOOL.exec(name) ?? []
    if (server && !isError) {
      const hits = op === 'select' ? (res.text?.match(/"id"\s*:/g) ?? []).length : 0 // one id per memory returned
      await update($, fornix, tally(server, hits, op === 'write' ? 1 : 0))
      void checkFornix($)
    }
    if (GIT_TOOLS.has(name)) void checkGit($)
    // a command run in the background (asked for, or moved there on its timeout) is a task until its notification
    const bgId = !isError && name === 'Bash' ? (res.result as { backgroundTaskId?: unknown } | undefined)?.backgroundTaskId : undefined
    const args = input as Record<string, unknown> // the fields read below, whichever tool's input this is
    if (typeof bgId === 'string') {
      const command = String(args.command ?? '')
      await putTask($, bgId, was => ({
        id: bgId,
        kind: 'shell',
        title: String(args.description ?? '') || command.split('\n')[0]!.slice(0, 120),
        type: 'shell',
        status: 'running',
        isBackground: true,
        startedAt: was?.startedAt ?? t0,
        command,
        parentId: agentId,
      }))
    }
    if (!isError && (name === 'TaskStop' || name === 'KillShell')) {
      const stopped = String(args.task_id ?? args.shell_id ?? '')
      const at = await $.clock.now()
      if (stopped) await putTask($, stopped, t => t && { ...t, status: 'killed', endedAt: t.endedAt ?? at })
    }
    // per file, relative to the working directory: reads, and edits/writes with the lines they changed
    const path = !isError && 'file_path' in input ? rel(String(input.file_path), cwd) : ''
    const isRead = path !== '' && name === 'Read'
    const isWrite = path !== '' && (name === 'Edit' || name === 'Write')
    await update($, stats, s => {
      const reads = s.byRead ?? {} // absent in a session started before 0.18
      const writes = s.byWrite ?? {}
      const was = writes[path] ?? { n: 0, adds: 0, dels: 0 }
      return {
        ...s,
        calls: s.calls + 1,
        failed: s.failed + (isError ? 1 : 0),
        ms: s.ms + ms,
        adds: s.adds + (done.adds ?? 0),
        dels: s.dels + (done.dels ?? 0),
        subagent: s.subagent + (agentId ? 1 : 0),
        byTool: { ...s.byTool, [name]: (s.byTool[name] ?? 0) + 1 },
        byRead: isRead ? { ...reads, [path]: (reads[path] ?? 0) + 1 } : reads,
        byWrite: isWrite ? { ...writes, [path]: { n: was.n + 1, adds: was.adds + (done.adds ?? 0), dels: was.dels + (done.dels ?? 0) } } : writes,
        slowest: [...(s.slowest ?? []), { tool: name, summary: done.summary.slice(0, 80), ms }].sort((a, b) => b.ms - a.ms).slice(0, 3),
      }
    })

    return res
  }).catch(($, e, next) => next(e)) // ponytail: an observer never blocks a tool; next(e) replays if already run

  // Agents tab: each subagent from its spawn; its end comes with its turn.complete
  on('agent.spawn', async ($, e, next) => {
    const r = await next(e)
    const id = r.agentId
    if (id) {
      const now = await $.clock.now()
      await putTask($, id, was => ({
        id,
        kind: 'agent',
        title: e.description || e.name || e.subagentType,
        type: e.isTeammate ? 'teammate' : e.subagentType,
        status: 'running',
        isBackground: e.background,
        startedAt: was?.startedAt ?? now,
        model: r.model,
        parentId: e.parentAgentId,
      }))
    }

    return r
  }).catch(($, e, next) => next(e))

  // a background task's notification: the task ended (or failed, or was stopped), with a line on how
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind === 'task-notification') {
      const found = taskNotificationOf(e.text)
      const now = await $.clock.now()
      if (found) await putTask($, found.id, t => t && { ...t, status: endedAs(found.status), endedAt: t.endedAt ?? now, label: found.summary ?? t.label })
      if (e.turnId === undefined) isNotificationTurn = true // delivered into no running turn: it starts one
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // the context window's fill and the plan's rate limits, as the status line has them
  on('session.measure', async ($, e, next) => {
    await update($, usage, () => usageOf(e.context, e.rateLimits, e.cost))
    // a plan limit passing 80%, then 95%: one notification each; a reset window drops back and can alert again
    const now = await $.clock.now()
    for (const l of e.rateLimits) {
      const level = LIMIT_ALERTS.find(t => l.percentUsed >= t) ?? 0
      if (level > (limitAlerted.get(l.kind) ?? 0)) {
        const text = [`${limitLabel(l.kind)}: ${l.percentUsed}% used`, resetsIn(l.resetsAt, now)].filter(Boolean).join(' · ')
        void $.ui.notify(text, { title: 'Claude', key: `limit-${l.kind}` }).catch(() => {})
      }
      limitAlerted.set(l.kind, level)
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // the session waiting on the person: the header says on what, and a notification follows if it waits a while
  on('session.state', async ($, e, next) => {
    const now = e.status === 'waiting' ? (e.waitingFor ?? 'input needed') : null
    if (now !== (await read($, waiting))) {
      await update($, waiting, () => now)
      waitTimer?.cancel()
      waitTimer = undefined
      if (now) {
        waitTimer = $.clock.after(WAIT_NOTIFY_MS, () => {
          void $.ui.notify(WAIT_NOTE[now] ?? `Claude is waiting: ${now}`, { title: 'Claude', key: 'waiting' }).catch(() => {})
        })
      } else void $.ui.cancelNotify('waiting').catch(() => {})
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // the search box (search-box.tsx) posts { type: 'search', text } or { type: 'clear' }
  on('ui.message', { requestId: PANE }, async ($, e) => {
    const data = (e.data ?? {}) as { type?: string; text?: unknown; channel?: unknown }
    const text = data.type === 'search' && typeof data.text === 'string' ? data.text : ''
    const isSearch = data.type === 'search' || data.type === 'clear'
    // a server card's search box names its server; only ever a fornix one is asked
    if (typeof data.channel === 'string') {
      if (isSearch && FORNIX_NAME.test(data.channel)) await searchFornix($, data.channel, text)
    } else if (isSearch) {
      await update($, draft, () => text)
      await update($, query, () => text)
      await update($, limit, () => 1)
    }

    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const els = $.ui.resolve(e)
    const { Box, Text, Button, Code, Markdown } = els
    // by surface, not `'Svg' in els`: the terminal's table carries an Svg that draws nothing
    const Svg = (e.surface === 'desktop' || e.surface === 'mobile') && 'Svg' in els ? els.Svg : undefined
    const isCli = e.surface === 'terminal'
    const Input = 'Input' in els ? els.Input : undefined
    const Client = 'Client' in els ? els.Client : undefined
    const [cwd, model, turns, now, list, pins, isWorking, st, q, typed] = await Promise.all([
      $.session.cwd(),
      $.session.model(),
      $.session.turns(),
      $.clock.now(),
      read($, calls),
      read($, pinned),
      read($, working),
      read($, stats),
      read($, query),
      read($, draft),
    ])
    // older tabs: 'status' was Activity; Statistics sits under the summary, Snippets beside History
    const stored = (await read($, tab)) as string
    const view: Tab = stored === 'status' ? 'activity' : stored === 'stats' ? 'summary' : stored === 'snippets' ? 'history' : (stored as Tab)
    const sm = await read($, summary)
    const servers = await read($, fornix)
    const found = await read($, fornixSearch)
    const acct = await read($, account)
    const use = await read($, usage)
    const repo = await read($, git)
    const wait = await read($, waiting)
    const diffs = await read($, gitDiffs)
    const parts = await read($, contextParts)
    const past = await read($, history)
    const draftMsg = await read($, commitDraft)
    const snips = await read($, snippets)
    const compact = await read($, isCompact)
    const taskList = await read($, tasks)
    const runningTasks = taskList.filter(t => !ENDED.has(t.status))
    const sessionId = await $.session.id().catch(() => '') // only to leave this session out of History
    await read($, mascotRev) // redraw when a mascot is uploaded or reset
    const pet = custom ?? DEFAULT_MASCOT // undefined: no mascot until one is picked
    const lim = await read($, limit)
    const promptList = await read($, prompts)
    const home = cwd.replace(/^\/(Users|home)\/[^/]+/, '~')
    const isBusy = isWorking || list.some(c => c.status === 'running')
    const shown = q.trim() ? list.filter(c => matches(c, q)) : list
    const search = async () => {
      const text = await read($, draft) // the box as it is now, not as it was drawn
      await update($, query, () => text)
      await update($, limit, () => 1)
    }
    const clear = async () => {
      await update($, draft, () => '')
      await update($, query, () => '')
      await update($, limit, () => 1)
    }
    isTextMascotShown = isCli && pet !== undefined && !compact
    const isActive = isBusy && !wait // waiting on the person is no work: the mascot rests
    isDancing = isActive
    const step = isCli && isActive ? await read($, beat) : 0 // read only here, so the desktop never redraws per beat
    const toggle = (id: string) => update($, pinned, ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]))
    const byRead = st.byRead ?? {}
    const byWrite = st.byWrite ?? {}
    const toolRows = Object.entries(st.byTool).map(([t, n]) => ({ name: prettyTool(t), n }))

    const icon = (k: IconKey, size = 16) =>
      Svg ? <Svg source={svgOf(k)} alt={k} width={size} height={size} /> : <Text>{emojiOf(k)}</Text>

    /** One row per file or tool, most first, each with a bar scaled to the largest count. */
    const counts = (id: string, rows: { name: string; n: number; extra?: JSX.Element }[], most = Infinity, fmt = (n: number) => `×${n}`) => {
      const sorted = [...rows].sort((a, b) => b.n - a.n).slice(0, most)
      const max = sorted[0]?.n ?? 1
      if (!sorted.length) return <Text dimColor>nothing yet</Text>
      return sorted.map(x => (
        <Box key={`${id}-${x.name}`} flexDirection="row" justifyContent="space-between" gap={2}>
          <Text wrap="truncate-start">{x.name}</Text>
          <Box flexDirection="row" gap={1} flexShrink={0}>
            {x.extra}
            <Text color="suggestion">{'▇'.repeat(Math.max(1, Math.round((x.n / max) * 8)))}</Text>
            <Text bold>{fmt(x.n)}</Text>
          </Box>
        </Box>
      ))
    }
    /** A card counting files read, files written or tool calls; its title opens the list of each and how often.
     *  `aside` sits beside the count; `body` rows show whether or not the list is open. */
    const countCard = (
      id: string,
      k: IconKey,
      title: string,
      n: number,
      rows: { name: string; n: number; extra?: JSX.Element }[],
      aside?: JSX.Element,
      body?: (JSX.Element | false)[],
    ) => {
      const isOpen = pins.includes(id)
      return (
        <Box key={`${id}-card`} flexDirection="column" borderStyle="round" borderColor={isOpen ? 'suggestion' : undefined} borderDimColor={!isOpen} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" gap={1}>
            <Box flexDirection="row" gap={1} alignItems="center">
              {icon(k, 16)}
              <Button key={id} plain dimColor={!isOpen} onPress={() => toggle(id)}>
                {`${title} ${isOpen ? '▾' : '▸'}`}
              </Button>
            </Box>
            <Box flexDirection="row" gap={1} flexShrink={0}>
              {aside}
              <Text bold>{n}</Text>
            </Box>
          </Box>
          {body && <Box flexDirection="column" marginTop={1}>{body}</Box>}
          {isOpen && (
            <Box flexDirection="column" marginTop={1}>
              {counts(id, rows)}
            </Box>
          )}
        </Box>
      )
    }
    /** A titled card of the Statistics tab. */
    const card = (key: string, k: IconKey, title: string, body: (JSX.Element | false)[]) => (
      <Box key={key} flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
        <Box flexDirection="row" gap={1} alignItems="center" marginBottom={1}>
          {icon(k, 16)}
          <Text dimColor bold>
            {title}
          </Text>
        </Box>
        {body}
      </Box>
    )

    const row = (label: string, value: string | JSX.Element) => (
      <Box key={`row-${label}`} flexDirection="row" justifyContent="space-between" gap={2}>
        <Text dimColor>{label}</Text>
        {typeof value === 'string' ? (
          <Text bold wrap="truncate-start">
            {value}
          </Text>
        ) : (
          value
        )}
      </Box>
    )

    const placeholder = 'Search tasks: tool, file, command, output…'
    // A Client draws its own full-width field (the surface's Input keeps a fixed width); the plain Input is the fallback.
    const searchBar = Client ? (
      <Client key="search" module="./search-box.tsx" props={{ value: q, placeholder, isTerminal: isCli }} width="100%" />
    ) : Input && (
      <Box flexDirection="column" gap={1} width="100%" alignItems="stretch">
        <Box flexDirection="column" width="100%" alignItems="stretch">
          <Input
            key="search"
            placeholder={placeholder}
            value={typed}
            onInput={v => update($, draft, () => v)}
            onSubmit={v => update($, draft, () => v).then(search)}
          />
        </Box>
        <Box flexDirection="row" gap={1} justifyContent="flex-end">
          <Button key="search-go" label="Search" variant="primary" onPress={search} />
          <Button key="search-clear" label="Clear" onPress={clear} />
        </Box>
      </Box>
    )
    const matchLine = q.trim() !== '' && (
      <Text dimColor>
        {shown.length} of {list.length} tasks match “{q.trim()}”
      </Text>
    )
    const emptyNote =
      list.length === 0 ? "Waiting for the agent's first tool call…" : shown.length === 0 ? `No tasks match “${q.trim()}”.` : ''

    const setTab = async (t: Tab) => {
      if (t === 'agents') await refreshAgents($).catch(() => {})
      if (t === 'git') await Promise.all([checkGit($), loadGitMore($)])
      if (t === 'history') {
        await editSnippets($)
        // the stored list: sessions in other windows save to it too
        const saved = await $.store.get('history')
        await update($, history, () => (Array.isArray(saved) ? (saved as HistoryEntry[]) : []))
      }
      await update($, tab, () => t)
    }
    const tabButton = (t: Tab, label: string) => (
      <Button key={`tab-${t}`} label={label} variant={view === t ? 'primary' : 'secondary'} onPress={() => setTab(t)} />
    )

    const tabBar = (
      <Box flexDirection="row" gap={1} flexWrap="wrap">
        {tabButton('summary', 'Summary')}
        {tabButton('activity', 'Activity')}
        {tabButton('agents', runningTasks.length ? `Agents (${runningTasks.length})` : 'Agents')}
        {tabButton('git', repo?.files.length ? `Git (${repo.files.length})` : 'Git')}
        {tabButton('fornix', servers.some(sv => sv.state === 'down') ? 'Fornix ✕' : servers.length > 1 ? `Fornix (${servers.length})` : 'Fornix')}
        {tabButton('history', 'History & Snippets')}
      </Box>
    )

    // Upload: the macOS file dialog, then the bundled converter (ffmpeg) shrinks the GIF for both surfaces.
    const uploadMascot = async () => {
      const home = (await $.env.get('HOME')) ?? ''
      const env = { HOME: home, PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' }
      const pick = await $.process
        .run(['osascript', '-e', 'POSIX path of (choose file with prompt "Choose a GIF for your mascot" of type {"com.compuserve.gif"})'], {
          env,
          timeoutMs: 300_000,
        })
        .catch(() => undefined)
      if (!pick) return void $.ui.toast('Upload needs the macOS file dialog (osascript), which is not available here')
      if (pick.exitCode !== 0) return // cancelled
      void $.ui.toast('Converting your GIF…')
      // the converter rides in the plugin's code (fed to `python3 -`), so no install folder is assumed
      const built = await $.process
        .run(['python3', '-', pick.stdout.trim(), '--json'], { env, stdin: BUILD_MASCOT_PY, timeoutMs: 120_000 })
        .catch(err => ({ exitCode: 1, stdout: '', stderr: String(err) }))
      let assets: unknown
      try {
        assets = built.exitCode === 0 ? JSON.parse(built.stdout) : undefined
      } catch {}
      if (!isMascot(assets)) return void $.ui.toast(`Could not use that GIF: ${built.stderr.trim().split('\n').pop() || 'conversion failed'}`)
      await $.store.set('mascot', assets)
      custom = assets
      await update($, mascotRev, n => n + 1)
      void $.ui.toast('Mascot updated')
    }
    // the working directory opens in Finder (macOS `open`)
    const openCwd = async () => {
      const ran = await $.process.run(['open', cwd]).catch(() => undefined)
      void $.ui.toast(ran?.exitCode === 0 ? `Opened ${home} in Finder` : `Could not open ${home}`)
    }
    const compactNow = async () => {
      const r = await $.session.compact().catch(err => ({ skip: errText(err) }))
      if ('skip' in r && r.skip) void $.ui.toast(`Could not compact: ${String(r.skip)}`)
    }
    // Statistics' Failed row: Activity, filtered to failed and denied calls across every prompt kept
    const showFailed = async () => {
      await update($, draft, () => FAILED_FILTER)
      await update($, query, () => FAILED_FILTER)
      await update($, limit, () => promptList.length + 1)
      await setTab('activity')
    }
    // a report as Markdown on the clipboard; a surface with no clipboard gets a file in the home folder
    const copyText = async (text: string, at: number) => {
      const copied = await $.ui.copy({ text, surface: e.surface }).catch(err => ({ isCopied: false as const, reason: errText(err) }))
      if (copied.isCopied) return void $.ui.toast('Session report copied as Markdown')
      const file = `${(await $.env.get('HOME')) ?? cwd}/claude-session-${new Date(at).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`
      const saved = await $.fs.write(file, text).then(() => true, () => false)
      void $.ui.toast(saved ? `No clipboard here: saved the report to ${file.replace(/^\/(Users|home)\/[^/]+/, '~')}` : 'Could not copy or save the report')
    }
    const copyReport = async () => {
      const [ps, sm2, all, st2, u, g, at] = await Promise.all([read($, prompts), read($, summary), read($, calls), read($, stats), read($, usage), read($, git), $.clock.now()])
      await copyText(sessionMarkdown({ where: home, model, summary: sm2, stats: st2, prompts: ps, calls: all, usage: u, git: g, now: at }), at)
    }
    const copyPast = async (entry: HistoryEntry) => {
      const text = await $.store.get(`report:${entry.id}`)
      if (typeof text !== 'string') return void $.ui.toast('That session’s report was not kept')
      await copyText(text, entry.updatedAt)
    }
    const toggleCompact = async () => {
      await $.store.set('compactHeader', !compact)
      await update($, isCompact, () => !compact)
    }
    const copyDraft = async () => {
      if (!draftMsg?.text) return
      const r = await $.ui.copy({ text: draftMsg.text, surface: e.surface }).catch(() => ({ isCopied: false }))
      void $.ui.toast(r.isCopied ? 'Commit message copied' : 'No clipboard here: select the message to copy it')
    }
    // a snippet is whatever the prompt box holds: type it there (several lines are fine), then save it here
    const saveSnippet = async () => {
      const text = (await $.prompt.read()).text.trim()
      if (!text) return void $.ui.toast('Type the prompt in the prompt box first, then save it here')
      await editSnippets($, list => [text.slice(0, 2000), ...list.filter(x => x !== text)])
      void $.ui.toast('Snippet saved for this folder')
    }
    const useSnippet = async (text: string) => {
      const r = await $.prompt.fill({ text }).catch(() => ({ isFilled: false }))
      if (!r.isFilled) void $.ui.toast('There is no prompt box to fill here')
    }
    // a changed file's diff, read fresh each time it opens
    const openDiff = async (f: { code: string; path: string }) => {
      const id = `git-diff:${f.path}`
      if (!pins.includes(id)) await loadDiff($, f)
      await toggle(id)
    }
    // the context window by category, counted each time the meter opens
    const openContext = async () => {
      if (!pins.includes('context-parts')) {
        await update($, contextParts, () => null)
        void $.session
          .usage({ breakdown: 'summary' })
          .then(u => (u.context.breakdown?.categories ?? []).filter(c => !c.isDeferred && c.tokens > 0 && c.id !== 'free_space'))
          .catch(() => [])
          .then(rows => update($, contextParts, () => rows.map(c => ({ name: c.name, tokens: c.tokens }))))
      }
      await toggle('context-parts')
    }
    const resetMascot = async () => {
      await $.store.delete('mascot')
      custom = undefined
      await update($, mascotRev, n => n + 1)
      void $.ui.toast(DEFAULT_MASCOT ? 'Back to the default mascot' : 'Mascot removed')
    }

    // a prompt heading scrolls the chat to where that prompt was sent
    const jumpTo = async (p: Prompt | undefined) => {
      if (!p?.rowId) return void $.ui.toast('That prompt was sent before the panel could link it')
      const r = await $.ui.scroll({ to: { requestId: p.rowId }, block: 'start' }).catch(err => ({ deny: String(err) }))
      if (r.deny) void $.ui.toast(`Could not scroll to prompt ${p.n}: ${r.deny}`)
    }

    // Activity groups: one per prompt, newest first; tasks from before the first prompt the panel saw go last.
    const current = promptList[promptList.length - 1]?.id
    const groups = [
      ...[...promptList].reverse().map(p => ({ prompt: p as Prompt | undefined, tasks: shown.filter(c => c.promptId === p.id) })),
      { prompt: undefined, tasks: shown.filter(c => !c.promptId || !promptList.some(p => p.id === c.promptId)) },
    ].filter(g => g.tasks.length > 0 || (g.prompt !== undefined && g.prompt.id === current && !q.trim()))
    const visibleGroups = groups.slice(0, lim)
    const taskCard = (c: Call, isOpen: boolean) => (
      <Box
        key={`call-${c.id}`}
        flexDirection="column"
        borderStyle="round"
        borderColor={c.status === 'done' ? undefined : TINT[c.status]}
        borderDimColor={c.status === 'done'}
        hover={{ borderColor: 'suggestion' }}
        paddingX={1}
      >
        <Box flexDirection="row" gap={1} alignItems="center">
          {icon(iconFor(c.tool))}
          <Button key={`toggle-${c.id}`} plain onPress={() => toggle(c.id)}>
            <Text bold>{prettyTool(c.tool)}</Text>
            <Text dimColor> {isOpen ? '▾' : '▸'}</Text>
          </Button>
        </Box>
        {c.summary !== '' && <Text wrap="truncate-middle">{c.summary}</Text>}
        <Box flexDirection="row" gap={1} flexWrap="wrap">
          <Text backgroundColor={TINT[c.status]} color="inverseText" bold>
            {` ${BADGE[c.status]} `}
          </Text>
          {c.ms !== undefined && <Text dimColor>⏱ {fmtDur(c.ms)}</Text>}
          {c.adds !== undefined && <Text color="success">+{c.adds}</Text>}
          {c.dels !== undefined && <Text color="error">−{c.dels}</Text>}
          {c.stat && <Text dimColor>{c.stat}</Text>}
          {c.agentId && <Text color="claude">◆ subagent</Text>}
        </Box>
        {isOpen &&
          c.sections.map(s => (
            <Box flexDirection="column" marginTop={1}>
              <Text dimColor bold>
                {s.label.toUpperCase()}
              </Text>
              <Code source={s.source} format={s.format} language={s.language} path={s.path} startLine={s.startLine} />
            </Box>
          ))}
      </Box>
    )

    const ctxCells = Math.min(10, Math.round((use?.percent ?? 0) / 10))
    const ctxTint = (use?.percent ?? 0) >= CONTEXT_WARN ? 'error' : (use?.percent ?? 0) >= 60 ? 'warning' : 'success'
    const isContextOpen = pins.includes('context-parts')
    const changed = repo?.files.filter(f => f.code !== '??').length ?? 0
    const untracked = (repo?.files.length ?? 0) - changed
    const statsView = (
      <Box flexDirection="column" gap={1}>
        {countCard('stats-read', 'read', 'FILES READ', Object.keys(byRead).length, Object.entries(byRead).map(([name, n]) => ({ name, n })))}
        {countCard(
          'stats-written',
          'edit',
          'FILES WRITTEN',
          Object.keys(byWrite).length,
          Object.entries(byWrite).map(([name, v]) => ({
            name,
            n: v.n,
            extra: (
              <Text>
                <Text color="success">+{v.adds}</Text> <Text color="error">−{v.dels}</Text>
              </Text>
            ),
          })),
          <Text key="lines">
            <Text color="success">+{st.adds}</Text> <Text color="error">−{st.dels}</Text>
          </Text>,
        )}
        {countCard('stats-tools', 'activity', 'TOOL CALLS', st.calls, toolRows, undefined, [
          row(
            'Failed',
            st.failed ? (
              <Button key="stats-failed" plain onPress={showFailed}>
                <Text bold color="error">
                  {st.failed} ({Math.round((st.failed / st.calls) * 100)}%)
                </Text>
                <Text dimColor> ↗</Text>
              </Button>
            ) : (
              '0'
            ),
          ),
          row('Total time', st.calls ? `${fmtDur(st.ms)} · ${fmtDur(st.ms / st.calls)} each` : '—'),
          row('Run by subagents', String(st.subagent)),
          (st.slowest ?? []).length > 0 && (
            <Box key="slowest" flexDirection="column" marginTop={1}>
              <Text dimColor>Slowest</Text>
              {(st.slowest ?? []).map((x, i) => (
                <Box key={`slow-${i}`} flexDirection="row" justifyContent="space-between" gap={2}>
                  <Text wrap="truncate-end">{`${prettyTool(x.tool)} ${x.summary}`.trim()}</Text>
                  <Text bold>⏱ {fmtDur(x.ms)}</Text>
                </Box>
              ))}
            </Box>
          ),
        ])}
        {card('stats-session', 'terminal', 'SESSION', [
          row('Prompts', String(turns)),
          row('Tokens', `${fmtNum(st.tokensIn)} in · ${fmtNum(st.tokensOut)} out`),
          row('Session age', st.startedAt ? fmtDur(now - st.startedAt) : '—'),
        ])}
      </Box>
    )

    const activityView = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          {icon('activity')}
          <Text bold>ACTIVITY</Text>
          {isBusy ? <Text color="warning">● working…</Text> : <Text dimColor>○ idle</Text>}
        </Box>

        {searchBar}
        {matchLine}
        {emptyNote !== '' && (
          <Box borderStyle="round" borderDimColor paddingX={1}>
            <Text dimColor italic>
              {emptyNote}
            </Text>
          </Box>
        )}

        {visibleGroups.map((g, gi) => (
          <Box key={`prompt-${g.prompt?.id ?? 'earlier'}`} flexDirection="column" gap={1}>
            {promptList.length > 0 && (
              <Box flexDirection="row" gap={1} flexWrap="wrap">
                {g.prompt ? (
                  <Button key={`prompt-${g.prompt.id}`} plain onPress={() => jumpTo(g.prompt)}>
                    <Text color="claude" bold>
                      💬 Prompt {g.prompt.n}
                    </Text>
                    <Text> “{g.prompt.text.split('\n')[0]}”</Text>
                    <Text dimColor> ↗</Text>
                  </Button>
                ) : (
                  <Text color="claude" bold>
                    💬 Earlier activity
                  </Text>
                )}
                <Text dimColor>
                  · {g.tasks.length} task{g.tasks.length === 1 ? '' : 's'}
                </Text>
              </Box>
            )}
            {g.tasks.length === 0 && (
              <Text dimColor italic>
                No tool calls for this prompt yet.
              </Text>
            )}
            {g.tasks.map((c, i) => {
              const isOpen = (gi === 0 && i === 0) !== pins.includes(c.id) // the newest opens by itself; a click flips any task
              return taskCard(c, isOpen)
            })}
          </Box>
        ))}

        {groups.length > lim && (
          <Button
            key="load-more"
            label={`Load more (previous prompt · ${groups.length - lim} older)`}
            onPress={() => update($, limit, n => n + 1)}
          />
        )}
      </Box>
    )

    const summaryView = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          {icon('summary')}
          <Text bold>SUMMARY</Text>
          <Box flexGrow={1}>
            <Text dimColor wrap="truncate-end">
              {sm.isUpdating ? '↻ updating…' : sm.prompt ? `after prompt ${sm.prompt} · ${fmtDur(Math.max(0, now - sm.updatedAt))} ago` : ''}
            </Text>
          </Box>
          <Button key="export" plain onPress={copyReport}>
            <Text color="suggestion">⧉ Copy report</Text>
          </Button>
          <Button key="summary-refresh" plain onPress={() => summarize($)}>
            <Text color="suggestion">↻ Refresh</Text>
          </Button>
        </Box>
        {sm.text ? (
          <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
            <Markdown text={sm.text} />
          </Box>
        ) : (
          <Box borderStyle="round" borderDimColor paddingX={1}>
            <Text dimColor italic>
              {sm.isUpdating ? 'Writing the first summary…' : 'A short summary of this session appears here after each prompt finishes.'}
            </Text>
          </Box>
        )}
        {sm.error && <Text color="error">Could not update the summary: {sm.error}</Text>}
        {statsView}
      </Box>
    )

    const FX = {
      unknown: { tint: 'warning', badge: '… CHECKING' },
      ok: { tint: 'success', badge: '● CONNECTED' },
      down: { tint: 'error', badge: '✕ UNREACHABLE' },
    } as const
    const SYNC = { off: 'Off', readonly: 'Read-only', full: 'Full', detail: 'Detail' } as const
    const checkedAt = Math.max(0, ...servers.map(sv => sv.checkedAt))
    const serverCard = (sv: FornixServer) => {
      const id = `fornix-${sv.name}`
      const isOpen = (servers.length === 1) !== pins.includes(id) // a lone server opens by itself; a click flips any
      const search = found[sv.name]
      const memory = (m: FornixMemory) => (
        <Box key={`${id}-mem-${m.id}`} flexDirection="column">
          <Text>{m.text}</Text>
          <Text dimColor wrap="truncate-end">
            {[m.ts.slice(0, 10), m.score === undefined ? '' : `score ${m.score.toFixed(2)}`, ...m.tags.map(t => `#${t}`)].filter(Boolean).join(' ')}
          </Text>
        </Box>
      )
      const placeholder = `Search ${sv.name} memories…`
      const searchField = Client ? (
        <Client key={`${id}-search`} module="./search-box.tsx" props={{ value: search?.query ?? '', placeholder, isTerminal: isCli, channel: sv.name }} width="100%" />
      ) : (
        Input && <Input key={`${id}-search`} placeholder={placeholder} value={search?.query ?? ''} onSubmit={v => searchFornix($, sv.name, v)} />
      )
      const tagRows = Object.entries(
        sv.scopes.reduce<Record<string, number>>((all, sc) => {
          for (const [t, n] of Object.entries(sc.tags)) all[t] = (all[t] ?? 0) + n
          return all
        }, {}),
      ).map(([name, n]) => ({ name: `#${name}`, n }))
      return (
        <Box key={`${id}-card`} flexDirection="column" borderStyle="round" borderColor={sv.state === 'down' ? 'error' : undefined} borderDimColor={sv.state !== 'down'} paddingX={1}>
          <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
            {icon('plug')}
            <Button key={id} plain onPress={() => toggle(id)}>
              <Text bold>{sv.name}</Text>
              <Text dimColor> {isOpen ? '▾' : '▸'}</Text>
            </Button>
            <Text backgroundColor={FX[sv.state].tint} color="inverseText" bold>
              {` ${FX[sv.state].badge} `}
            </Text>
          </Box>
          {sv.sync && (
            <Box key={`${id}-sync`} flexDirection="row" justifyContent="space-between" alignItems="center" gap={2} flexWrap="wrap">
              <Text dimColor>Sync</Text>
              <Box flexDirection="row" gap={1} flexWrap="wrap">
                {(['off', 'readonly', 'full', 'detail'] as const).map(m => (
                  <Button key={`${id}-sync-${m}`} label={SYNC[m]} variant={sv.sync === m ? 'primary' : 'secondary'} onPress={() => setSync($, sv, m)} />
                ))}
              </Box>
            </Box>
          )}
          {row('Memories', sv.state === 'ok' ? `${sv.scopes.reduce((n, sc) => n + sc.count, 0)} in ${sv.scopes.length} scope${sv.scopes.length === 1 ? '' : 's'}` : '—')}
          {row('This session', `${sv.recalled} recalled · ${sv.written} written`)}
          {sv.sync === 'detail' &&
            row(
              'Detail log',
              !sv.logsDetail
                ? 'not logged: fornix logs only a repo opened on its own'
                : sv.state === 'ok'
                  ? `${sv.scopes.find(sc => sc.scope === 'detail')?.count ?? 0} actions logged`
                  : '—',
            )}
          {sv.state === 'down' && <Text dimColor>{sv.error ? `${sv.error} · ` : ''}reconnect it in /mcp</Text>}
          {isOpen && sv.state === 'ok' && (
            <Box flexDirection="column" gap={1} marginTop={1}>
              <Box flexDirection="column">
                <Text dimColor bold>SCOPES</Text>
                {counts(`${id}-scopes`, sv.scopes.map(sc => ({ name: sc.scope, n: sc.count })))}
              </Box>
              {tagRows.length > 0 && (
                <Box flexDirection="column">
                  <Text dimColor bold>TOP TAGS</Text>
                  {counts(`${id}-tags`, tagRows, 8)}
                </Box>
              )}
              <Box flexDirection="column" gap={1}>
                {searchField}
                {search ? (
                  <Text dimColor bold>
                    MATCHES FOR “{search.query}” · {search.hits.length}
                  </Text>
                ) : (
                  <Text dimColor bold>NEWEST MEMORIES</Text>
                )}
                {search?.error && <Text color="error">Could not search: {search.error}</Text>}
                {(search ? search.hits : sv.recent).length === 0 && !search?.error && (
                  <Text dimColor italic>{search ? 'Nothing stored matches that.' : 'The store is empty.'}</Text>
                )}
                {(search ? search.hits : sv.recent).map(memory)}
              </Box>
            </Box>
          )}
        </Box>
      )
    }
    const fornixView = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          {icon('plug')}
          <Text bold>FORNIX</Text>
          <Box flexGrow={1}>
            <Text dimColor wrap="truncate-end">
              {servers.length} server{servers.length === 1 ? '' : 's'}
              {checkedAt ? ` · checked ${fmtDur(Math.max(0, now - checkedAt))} ago` : ''}
            </Text>
          </Box>
          <Button key="fornix-refresh" plain onPress={() => checkFornix($)}>
            <Text color="suggestion">↻ Refresh</Text>
          </Button>
        </Box>
        {servers.length === 0 && (
          <Box flexDirection="column" gap={1} borderStyle="round" borderDimColor paddingX={1}>
            <Text dimColor italic>
              No fornix server in this folder's .mcp.json. Init fornix runs uvx fornix setup -y here; Set root runs
              .fornix/setup.sh --set-root for a folder over several repos. Then restart and approve it.
            </Text>
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              <Button key="fornix-init" label="Init fornix" variant="primary" onPress={() => initFornix($, 'uvx fornix setup -y')} />
              <Button key="fornix-set-root" label="Set root" variant="secondary" onPress={() => initFornix($, '.fornix/setup.sh --set-root')} />
            </Box>
          </Box>
        )}
        {servers.map(serverCard)}
      </Box>
    )

    const snippetsView = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
          {icon('todo')}
          <Text bold>SNIPPETS</Text>
          <Text dimColor>
            {snips.length} saved for this folder
          </Text>
          <Box flexGrow={1} />
          <Button key="snippet-save" plain onPress={saveSnippet}>
            <Text color="suggestion">＋ Save prompt box</Text>
          </Button>
        </Box>
        {snips.length === 0 && (
          <Box borderStyle="round" borderDimColor paddingX={1}>
            <Text dimColor italic>
              Type a prompt you reuse in the prompt box, then ＋ Save prompt box. Click a saved one to put it back in the box, ready to edit and send.
            </Text>
          </Box>
        )}
        {snips.map((text, i) => {
          const [first = '', ...more] = text.split('\n')
          return (
            <Box key={`snippet-${i}`} flexDirection="row" gap={1} alignItems="center" borderStyle="round" borderDimColor paddingX={1}>
              <Box flexGrow={1} flexShrink={1}>
                <Button key={`snippet-use-${i}`} plain onPress={() => useSnippet(text)}>
                  <Text wrap="truncate-end">{first}</Text>
                  {more.length > 0 && <Text dimColor> +{more.length} line{more.length === 1 ? '' : 's'}</Text>}
                </Button>
              </Box>
              <Button key={`snippet-del-${i}`} plain onPress={() => editSnippets($, list => list.filter(x => x !== text))}>
                <Text dimColor>✕</Text>
              </Button>
            </Box>
          )
        })}
      </Box>
    )

    // the header in one line: status, context, folder and branch, the fullest plan limit
    const topLimit = [...(use?.limits ?? [])].sort((a, b) => b.percentUsed - a.percentUsed)[0]
    const compactLine = (
      <Box
        key="compact"
        flexDirection="row"
        gap={1}
        alignItems="center"
        flexWrap="wrap"
        {...(isCli ? {} : { borderStyle: 'round', borderColor: 'claude', paddingX: 1 })}
      >
        <Text bold color="claude">
          ✻
        </Text>
        {wait ? (
          <Text color="warning" bold>
            ⏸ waiting · {wait}
          </Text>
        ) : isBusy ? (
          <Text color="claude">♪ working</Text>
        ) : (
          <Text dimColor>idle</Text>
        )}
        {use?.percent !== undefined && <Text color={ctxTint}>· {use.percent}% context</Text>}
        <Button key="open-cwd-compact" plain onPress={openCwd}>
          <Text color="suggestion">· {home.split('/').pop() || home}</Text>
        </Button>
        {repo && (
          <Text color="claude">
            ⎇ {repo.branch}
            {repo.files.length ? <Text dimColor> · {repo.files.length} changed</Text> : null}
          </Text>
        )}
        {topLimit && (
          <Text color={topLimit.percentUsed >= CONTEXT_WARN ? 'error' : topLimit.percentUsed >= 60 ? 'warning' : undefined} dimColor={topLimit.percentUsed < 60}>
            · {limitLabel(topLimit.kind).replace(/ limit$/, '')} {topLimit.percentUsed}%
          </Text>
        )}
        <Box flexGrow={1} />
        <Button key="header-expand" plain onPress={toggleCompact}>
          <Text dimColor>▾ Expand</Text>
        </Button>
      </Box>
    )

    const pastHere = past.filter(x => x.cwd === cwd && x.id !== sessionId)
    const pastView = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          {icon('summary')}
          <Text bold>HISTORY</Text>
          <Text dimColor>
            {pastHere.length} earlier session{pastHere.length === 1 ? '' : 's'} in this folder
          </Text>
        </Box>
        {pastHere.length === 0 && (
          <Box borderStyle="round" borderDimColor paddingX={1}>
            <Text dimColor italic>
              Each session is kept here after its first summary, the newest {HISTORY_KEEP} across folders.
            </Text>
          </Box>
        )}
        {pastHere.map(entry => {
          const id = `history-${entry.id}`
          const isOpen = pins.includes(id)
          return (
            <Box key={`${id}-card`} flexDirection="column" borderStyle="round" borderDimColor={!isOpen} borderColor={isOpen ? 'suggestion' : undefined} paddingX={1}>
              <Box flexDirection="row" gap={1} alignItems="center">
                <Button key={id} plain onPress={() => toggle(id)}>
                  <Text bold wrap="truncate-end">
                    {entry.headline || entry.firstPrompt || 'A session'}
                  </Text>
                  <Text dimColor> {isOpen ? '▾' : '▸'}</Text>
                </Button>
                <Box flexGrow={1} />
                <Button key={`${id}-copy`} plain onPress={() => copyPast(entry)}>
                  <Text color="suggestion">⧉ Copy</Text>
                </Button>
              </Box>
              <Text dimColor wrap="truncate-end">
                {fmtDur(Math.max(0, now - entry.updatedAt))} ago · {entry.prompts} prompt{entry.prompts === 1 ? '' : 's'} · {entry.calls} tool calls
                {entry.failed ? ` (${entry.failed} failed)` : ''} · {entry.files} files +{entry.adds} −{entry.dels}
              </Text>
              {isOpen && (
                <Box flexDirection="column" marginTop={1}>
                  {entry.firstPrompt !== '' && <Text dimColor>First prompt: “{entry.firstPrompt}”</Text>}
                  {entry.summary ? <Markdown text={entry.summary} /> : <Text dimColor italic>No summary was written.</Text>}
                </Box>
              )}
            </Box>
          )
        })}
      </Box>
    )

    const TASK_BADGE: Record<BgTask['status'], [string, string]> = {
      pending: ['warning', '… STARTING'],
      running: ['warning', '● RUNNING'],
      waiting: ['warning', '⏸ WAITING'],
      idle: ['suggestion', '○ IDLE'],
      completed: ['success', '✓ DONE'],
      failed: ['error', '✕ FAILED'],
      killed: ['error', '■ STOPPED'],
    }
    const taskTitle = (id: string) => taskList.find(t => t.id === id)?.title
    const bgCard = (t: BgTask) => {
      const id = `task-${t.id}`
      const isOpen = pins.includes(id)
      const [tint, badge] = TASK_BADGE[t.status]
      const meta = [
        t.type,
        t.kind === 'agent' && t.isBackground ? 'background' : '',
        fmtDur(Math.max(0, (t.endedAt ?? now) - t.startedAt)),
        t.tokens ? `${fmtNum(t.tokens)} tokens` : '',
        t.model ?? '',
        t.parentId ? `from ${taskTitle(t.parentId) ?? 'a subagent'}` : '',
      ].filter(Boolean)
      return (
        <Box
          key={`${id}-card`}
          flexDirection="column"
          borderStyle="round"
          borderColor={t.status === 'failed' ? 'error' : ENDED.has(t.status) ? undefined : 'warning'}
          borderDimColor={ENDED.has(t.status) && t.status !== 'failed'}
          paddingX={1}
        >
          <Box flexDirection="row" gap={1} alignItems="center">
            {icon(t.kind === 'shell' ? 'terminal' : 'agent')}
            <Box flexGrow={1} flexShrink={1}>
              <Button key={id} plain onPress={() => toggle(id)}>
                <Text bold wrap="truncate-end">
                  {t.title}
                </Text>
                <Text dimColor> {isOpen ? '▾' : '▸'}</Text>
              </Button>
            </Box>
            <Text backgroundColor={tint} color="inverseText" bold>
              {` ${badge} `}
            </Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {meta.join(' · ')}
          </Text>
          {t.label && !isOpen && (
            <Text wrap="truncate-end">{t.label.split('\n')[0]}</Text>
          )}
          {isOpen && (
            <Box flexDirection="column" marginTop={1} gap={1}>
              {t.label && <Text>{t.label}</Text>}
              {t.command && <Code source={t.command} language="bash" />}
              <Text dimColor>id {t.id}</Text>
            </Box>
          )}
        </Box>
      )
    }
    const finishedTasks = taskList.filter(t => ENDED.has(t.status))
    const agentsView = (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1} alignItems="center">
          {icon('agent')}
          <Text bold>AGENTS</Text>
          <Box flexGrow={1}>
            <Text dimColor wrap="truncate-end">
              {runningTasks.length} running · {finishedTasks.length} finished
            </Text>
          </Box>
          <Button key="agents-refresh" plain onPress={() => refreshAgents($)}>
            <Text color="suggestion">↻ Refresh</Text>
          </Button>
        </Box>
        {taskList.length === 0 && (
          <Box borderStyle="round" borderDimColor paddingX={1}>
            <Text dimColor italic>
              Subagents and commands Claude runs in the background show here, from start to finish.
            </Text>
          </Box>
        )}
        {runningTasks.map(bgCard)}
        {finishedTasks.length > 0 && runningTasks.length > 0 && (
          <Text dimColor bold>
            FINISHED
          </Text>
        )}
        {finishedTasks.map(bgCard)}
      </Box>
    )

    // what this folder keeps: the prompts saved to reuse, then the sessions before this one
    // Git: the tree, a commit box Haiku can fill, stashes, branches, and what the last command printed
    const more = await read($, gitMore)
    const out = await read($, gitOut)
    const arm = await read($, armed)
    if (view === 'git' && repo && !more) void loadGitMore($) // a tab restored from an earlier session
    const stagedN = repo?.files.filter(isStaged).length ?? 0
    // a destructive action takes two presses: the first arms it and says what the second does
    const twice = (key: string, run: () => Promise<unknown>) => async () => {
      if ((await read($, armed)) !== key) return void (await update($, armed, () => key))
      await run()
    }
    const setMsg = (text: string) => update($, commitDraft, d => ({ isDrafting: false, ...d, text, error: undefined }))
    const commit = async () => {
      const msg = (await read($, commitDraft))?.text.trim() ?? ''
      if (!msg) return draftCommit($) // nothing written yet: Haiku drafts one to read over first
      const g = await read($, git)
      if (!g?.files.some(isStaged) && !(await runGit($, ['add', '-A']))) return
      if (await runGit($, ['commit', '-F', '-'], msg)) await update($, commitDraft, () => null)
    }
    const gitButton = (key: string, label: string, run: () => Promise<unknown>, tint?: 'error' | 'success') => (
      <Button key={key} plain onPress={run}>
        <Text color={arm === key ? 'error' : (tint ?? 'suggestion')}>{arm === key ? `${label}: press again` : label}</Text>
      </Button>
    )
    const gitCard = (key: string, title: string, aside: JSX.Element | false, body: JSX.Element | (JSX.Element | false)[]) => (
      <Box key={key} flexDirection="column" borderStyle="round" borderDimColor paddingX={1}>
        <Box flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
          <Text dimColor bold>
            {title}
          </Text>
          <Box flexGrow={1} />
          {aside}
        </Box>
        {body}
      </Box>
    )
    const fileRow = (f: { code: string; path: string }) => {
      const path = gitPath(f.path)
      const [x = ' ', y = ' '] = f.code
      const isDiffOpen = pins.includes(`git-diff:${f.path}`)
      const diff = diffs[f.path]
      return (
        <Box key={`git-${f.path}`} flexDirection="column">
          <Box flexDirection="row" gap={1} alignItems="center">
            <Button key={`git-file-${f.path}`} plain onPress={() => openDiff(f)}>
              <Text color="success">{x.replace(' ', '·')}</Text>
              <Text color={y === '?' ? 'warning' : 'error'}>{y.replace(' ', '·')}</Text>
              <Text wrap="truncate-start"> {f.path}</Text>
              <Text dimColor> {isDiffOpen ? '▾' : '▸'}</Text>
            </Button>
            <Box flexGrow={1} />
            {y !== ' ' && gitButton(`git-add-${f.path}`, '＋ stage', () => runGit($, ['add', '-A', '--', path]), 'success')}
            {isStaged(f) && gitButton(`git-unstage-${f.path}`, '− unstage', () => runGit($, ['reset', '-q', '--', path]))}
            {!' ?'.includes(y) && gitButton(`git-discard-${f.path}`, '↺ discard', twice(`git-discard-${f.path}`, () => runGit($, ['restore', '--', path])))}
          </Box>
          {isDiffOpen && <Code source={diff ?? 'loading…'} format={diff?.startsWith('@@') ? 'diff' : undefined} path={path} />}
        </Box>
      )
    }
    const outView = out && (
      <Box key="git-output" flexDirection="column">
        <Box flexDirection="row" gap={1} alignItems="center">
          <Text color={out.isRunning ? 'suggestion' : out.isOk ? 'success' : 'error'} wrap="truncate-end">
            {out.isRunning ? '…' : out.isOk ? '✓' : '✕'} {out.cmd}
          </Text>
          <Box flexGrow={1} />
          <Button key="git-output-close" plain onPress={() => update($, gitOut, () => null)}>
            <Text dimColor>✕</Text>
          </Button>
        </Box>
        {out.text !== '' && <Code source={out.text} />}
      </Box>
    )
    // no repo here: start one, or clone one into the folder while it is still empty (Finder's .DS_Store aside)
    const entries = view === 'git' && !repo ? await $.fs.list().catch(() => undefined) : undefined
    const isEmptyDir = entries?.every(x => x.name === '.DS_Store') ?? false
    // the section header, as Fornix's: icon, title, a dim line of state, ↻ Refresh
    const gitHead = (
      <Box key="git-head" flexDirection="row" gap={1} alignItems="center">
        {icon('git')}
        <Text bold>GIT</Text>
        <Box flexGrow={1}>
          <Text dimColor wrap="truncate-end">
            {repo ? `⎇ ${repo.branch} · ${repo.upstream ? `→ ${repo.upstream}` : 'no upstream'}` : 'not a repository'}
            {repo && repo.ahead > 0 && <Text color="success"> ↑{repo.ahead}</Text>}
            {repo && repo.behind > 0 && <Text color="warning"> ↓{repo.behind}</Text>}
          </Text>
        </Box>
        <Button key="git-tab-refresh" plain onPress={() => checkGit($).then(() => loadGitMore($))}>
          <Text color="suggestion">↻ Refresh</Text>
        </Button>
      </Box>
    )
    const gitView = !repo ? (
      <Box flexDirection="column" gap={1}>
        {gitHead}
        <Box key="git-none" flexDirection="column" gap={1} borderStyle="round" borderDimColor paddingX={1}>
          <Text dimColor italic>
            This folder is not a git repository. Init git runs git init here
            {isEmptyDir ? '; while the folder is empty you can clone a repository into it instead, by its URL.' : '.'}
          </Text>
          <Box flexDirection="row" gap={1} flexWrap="wrap">
            <Button key="git-init" label="Init git" variant="primary" onPress={() => runGit($, ['init'])} />
          </Box>
          {isEmptyDir && Input && (
            <Input
              key="git-clone"
              placeholder="Repository URL, then Enter to clone it here"
              submitLabel="clone"
              onSubmit={async v => {
                if (!v.trim()) return
                await $.fs.remove(`${cwd}/.DS_Store`).catch(() => {}) // git clones only into a folder with nothing in it
                await runGit($, ['clone', '--', v.trim(), '.'])
              }}
            />
          )}
        </Box>
        {outView}
      </Box>
    ) : (
      <Box flexDirection="column" gap={1}>
        {gitHead}
        <Box key="git-sync" flexDirection="row" gap={1} flexWrap="wrap">
          <Button key="git-pull" label={repo.behind ? `↓ Pull ${repo.behind}` : '↓ Pull'} variant="secondary" onPress={() => runGit($, ['pull', '--no-edit'])} />
          <Button
            key="git-push"
            label={repo.ahead ? `↑ Push ${repo.ahead}` : '↑ Push'}
            variant="secondary"
            // ponytail: a branch with no upstream goes to `origin`; pick a remote if one ever isn't
            onPress={() => runGit($, repo.upstream ? ['push'] : ['push', '-u', 'origin', 'HEAD'])}
          />
        </Box>
        {more?.remotes.length === 0 && Input && (
          <Input
            key="git-remote"
            placeholder="No remote yet: its URL, then Enter, adds it as origin for Push and Pull"
            submitLabel="add"
            onSubmit={v => v.trim() !== '' && runGit($, ['remote', 'add', '--', 'origin', v.trim()])}
          />
        )}
        {outView}
        {gitCard(
          'git-changes',
          repo.files.length ? `CHANGES · ${stagedN} staged of ${repo.files.length}` : 'CHANGES',
          repo.files.length > 0 && (
            <Box flexDirection="row" gap={1}>
              {gitButton('git-add-all', '＋ Stage all', () => runGit($, ['add', '-A']), 'success')}
              {stagedN > 0 && gitButton('git-unstage-all', '− Unstage all', () => runGit($, ['reset', '-q']))}
              {gitButton('git-reset-hard', '⚠ Discard all', twice('git-reset-hard', () => runGit($, ['reset', '--hard', 'HEAD'])), 'error')}
            </Box>
          ),
          repo.files.length === 0
            ? [<Text dimColor>Nothing to commit: the working tree matches HEAD.</Text>]
            : [
                ...repo.files.slice(0, 50).map(fileRow),
                repo.files.length > 50 && <Text dimColor>… {repo.files.length - 50} more</Text>,
              ],
        )}
        {gitCard(
          'commit-box',
          'COMMIT',
          <Box flexDirection="row" gap={1}>
            <Button key="commit-draft" plain onPress={() => draftCommit($)}>
              <Text color="suggestion">{draftMsg?.isDrafting ? 'drafting…' : '✎ Draft message'}</Text>
            </Button>
            {!!draftMsg?.text && (
              <Button key="commit-copy" plain onPress={copyDraft}>
                <Text color="suggestion">⧉ Copy</Text>
              </Button>
            )}
            {draftMsg && (
              <Button key="commit-close" plain onPress={() => update($, commitDraft, () => null)}>
                <Text dimColor>✕</Text>
              </Button>
            )}
          </Box>,
          [
            Input ? (
              <Input
                key="commit-msg"
                rows={4}
                placeholder="Commit message: ✎ Draft writes one from the diff"
                submitLabel="commit"
                value={draftMsg?.text ?? ''}
                onInput={v => setMsg(v)}
                onSubmit={v => setMsg(v).then(commit)}
              />
            ) : (
              draftMsg?.text && <Code source={draftMsg.text} />
            ),
            draftMsg?.isDrafting === true && (
              <Text dimColor italic>
                drafting from the diff…
              </Text>
            ),
            !!draftMsg?.error && <Text color="error">Could not draft one: {draftMsg.error}</Text>,
            <Box flexDirection="row" gap={1} flexWrap="wrap">
              <Button
                key="git-commit"
                label={!draftMsg?.text.trim() ? '✎ Draft, then commit' : stagedN ? `✓ Commit ${stagedN} staged` : '✓ Commit all'}
                variant="primary"
                onPress={commit}
              />
              {gitButton('git-undo-commit', '↶ Undo last commit', twice('git-undo-commit', () => runGit($, ['reset', '--soft', 'HEAD~1'])))}
            </Box>,
          ],
        )}
        {gitCard(
          'git-stashes',
          `STASHES${more?.stashes.length ? ` · ${more.stashes.length}` : ''}`,
          repo.files.length > 0 && gitButton('git-stash', '⇩ Stash changes', () => runGit($, ['stash', 'push', '-u'])),
          (more?.stashes ?? []).map(st => (
            <Box key={`stash-${st.ref}`} flexDirection="row" gap={1} alignItems="center">
              <Text color="claude">{st.ref}</Text>
              <Text dimColor wrap="truncate-end">
                {st.text}
              </Text>
              <Box flexGrow={1} />
              {gitButton(`git-pop-${st.ref}`, '⇧ Pop', () => runGit($, ['stash', 'pop', st.ref]), 'success')}
              {gitButton(`git-drop-${st.ref}`, '✕ Drop', twice(`git-drop-${st.ref}`, () => runGit($, ['stash', 'drop', st.ref])), 'error')}
            </Box>
          )),
        )}
        {gitCard('git-branches', 'BRANCHES', false, [
          ...(more?.branches ?? []).map(b =>
            b === repo.branch ? (
              <Text key={`branch-${b}`}>
                <Text color="claude">● {b}</Text>
                <Text dimColor> current</Text>
              </Text>
            ) : (
              <Box key={`branch-${b}`} flexDirection="row" gap={1} alignItems="center">
                <Text>○ {b}</Text>
                <Box flexGrow={1} />
                {gitButton(`git-switch-${b}`, '⇄ Switch', () => runGit($, ['switch', b]))}
                {gitButton(`git-merge-${b}`, `⤵ Merge into ${repo.branch}`, () => runGit($, ['merge', '--no-edit', b]))}
              </Box>
            ),
          ),
          Input && (
            <Input
              key="git-new-branch"
              placeholder="New branch from here: name, then Enter"
              submitLabel="create"
              onSubmit={v => v.trim() !== '' && runGit($, ['switch', '-c', v.trim()])}
            />
          ),
        ])}
      </Box>
    )
    const historyView = (
      <Box flexDirection="column" gap={2}>
        {snippetsView}
        {pastView}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1}>
        {compact ? compactLine : (
          <Box key="header" flexDirection="column" gap={1}>
            <Box
              key="claude"
              flexDirection="row"
              gap={2}
              alignItems="center"
              {...(isCli ? {} : { borderStyle: 'round', borderColor: 'claude', paddingX: 1 })}
            >
              <Box key="mascot" flexDirection="column" flexShrink={0}>
                {!pet ? null : Svg ? (
                  <Svg
                    source={mascot(isActive, pet)}
                    alt={isActive ? 'Your mascot dancing while Claude works' : 'Your mascot, idle'}
                    width={pet.width}
                    height={pet.height}
                  />
                ) : isCli ? (
                  <Box flexDirection="column">
                    {mascotText(step, pet).map(row => (
                      <Text>{row.map(span => (span.color ? <Text color={span.color} backgroundColor={span.bg}>{span.text}</Text> : span.text))}</Text>
                    ))}
                  </Box>
                ) : (
                  <Text color="claude">✻</Text>
                )}
              </Box>
              <Box flexDirection="column" flexGrow={1}>
                <Text bold color="claude">
                  Claude
                </Text>
                {wait ? (
                  <Text color="warning" bold>
                    ⏸ waiting on you · {wait}
                  </Text>
                ) : isBusy ? (
                  <Text color="claude">♪ working…</Text>
                ) : (
                  <Text dimColor>idle · waiting for you</Text>
                )}
                <Text dimColor>{model}</Text>
                {use && (
                  <Box key="context" flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
                    <Button key="context-toggle" plain onPress={openContext}>
                      <Text color={ctxTint}>
                        {'█'.repeat(ctxCells)}
                        <Text dimColor>{'░'.repeat(10 - ctxCells)}</Text>
                      </Text>
                      <Text color={ctxTint}> {contextLine(use)}</Text>
                      <Text dimColor> {isContextOpen ? '▾' : '▸'}</Text>
                    </Button>
                    {(use.percent ?? 0) >= CONTEXT_WARN && !isBusy && (
                      <Button key="compact" plain onPress={compactNow}>
                        <Text color="suggestion">Compact</Text>
                      </Button>
                    )}
                  </Box>
                )}
                {isContextOpen && (
                  <Box key="context-parts" flexDirection="column">
                    {parts === null ? (
                      <Text dimColor italic>
                        counting…
                      </Text>
                    ) : (
                      counts('ctx', parts.map(c => ({ name: c.name, n: c.tokens })), Infinity, fmtNum)
                    )}
                  </Box>
                )}
              </Box>
              {/* the mascot controls sit at the card's right edge */}
              <Box flexDirection="column" alignItems="flex-end" alignSelf="flex-start" flexShrink={0}>
                <Button key="mascot-upload" plain onPress={uploadMascot}>
                  <Text color="suggestion">🖼 Change mascot</Text>
                </Button>
                {custom && (
                  <Button key="mascot-reset" plain onPress={resetMascot}>
                    <Text dimColor>{DEFAULT_MASCOT ? '↺ Default' : '✕ Remove'}</Text>
                  </Button>
                )}
                <Button key="header-compact" plain onPress={toggleCompact}>
                  <Text dimColor>▴ Compact</Text>
                </Button>
              </Box>
            </Box>

            <Box key="cwd" flexDirection="column" borderStyle="round" borderColor="suggestion" paddingX={1}>
              <Box flexDirection="row" gap={1} alignItems="center">
                {icon('folder', 18)}
                <Text dimColor bold>
                  WORKING DIRECTORY
                </Text>
              </Box>
              <Button key="open-cwd" plain onPress={openCwd}>
                <Text bold color="suggestion" wrap="truncate-start">
                  {home}
                </Text>
                <Text dimColor> ↗</Text>
              </Button>
              {repo && (
                <Box key="git" flexDirection="row" gap={1} alignItems="center" flexWrap="wrap">
                  <Text color="claude">⎇ {repo.branch}</Text>
                  {repo.ahead > 0 && <Text color="success">↑{repo.ahead}</Text>}
                  {repo.behind > 0 && <Text color="warning">↓{repo.behind}</Text>}
                  {repo.files.length === 0 ? (
                    <Text dimColor>· clean</Text>
                  ) : (
                    <Button key="git-toggle" plain dimColor onPress={() => setTab('git')}>
                      {`· ${[changed && `${changed} changed`, untracked && `${untracked} untracked`].filter(Boolean).join(' · ')} ▸`}
                    </Button>
                  )}
                  <Box flexGrow={1} />
                  <Button key="git-refresh" plain onPress={() => checkGit($)}>
                    <Text color="suggestion">↻</Text>
                  </Button>
                </Box>
              )}
            </Box>

            <Box key="account" flexDirection="column" borderStyle="round" borderColor="suggestion" paddingX={1}>
              <Box flexDirection="row" gap={1} alignItems="center">
                {icon('user', 18)}
                <Text dimColor bold>
                  SIGNED IN AS
                </Text>
                <Box flexGrow={1} />
                <Button key="account-refresh" plain onPress={() => readAccount($)}>
                  <Text color="suggestion">↻</Text>
                </Button>
              </Box>
              {acct ? (
                <Box flexDirection="column">
                  <Text bold color="suggestion" wrap="truncate-end">
                    {accountLines(acct).login}
                  </Text>
                  <Text>
                    <Text dimColor>Plan </Text>
                    {accountLines(acct).plan}
                  </Text>
                  {PAYG.has(acct.method) && use?.cost && (
                    <Text>
                      <Text dimColor>Cost so far </Text>
                      <Text bold>~${use.cost.usd.toFixed(2)}</Text>
                      <Text dimColor> estimate{use.cost.hasUnknownPrice ? ', a model priced at another’s rates' : ''}</Text>
                    </Text>
                  )}
                  {use?.limits.map(l => (
                    <Box key={`limit-${l.kind}`} flexDirection="row" justifyContent="space-between" gap={2}>
                      <Text dimColor>{limitLabel(l.kind)}</Text>
                      <Text>
                        <Text bold color={l.percentUsed >= CONTEXT_WARN ? 'error' : l.percentUsed >= 60 ? 'warning' : undefined}>
                          {l.percentUsed}% used
                        </Text>
                        {resetsIn(l.resetsAt, now) ? <Text dimColor> · {resetsIn(l.resetsAt, now)}</Text> : null}
                      </Text>
                    </Box>
                  ))}
                </Box>
              ) : (
                <Text dimColor italic>
                  checking…
                </Text>
              )}
            </Box>
          </Box>
        )}

        {tabBar}

        {view === 'fornix' ? fornixView : view === 'activity' ? activityView : view === 'history' ? historyView : view === 'agents' ? agentsView : view === 'git' ? gitView : summaryView}
      </Box>
    )
  })
}
