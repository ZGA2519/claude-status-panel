import type { Account, Call, FornixServer, GitStatus, HistoryEntry, Prompt, Section, SessionSummary, Stats, Usage } from '../types'

// ponytail: per-section caps keep $.state small; raise if a panel needs more
const MAX_LINES = 150
const MAX_CHARS = 8000

export type Res = { result?: unknown; text?: string; isError?: boolean; deny?: string }
export type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] }
type Shown = Pick<Call, 'summary' | 'stat' | 'adds' | 'dels' | 'sections'>

export function clip(text: string): string {
  const lines = text.split('\n')
  let out = lines.slice(0, MAX_LINES).join('\n')
  if (out.length > MAX_CHARS) out = out.slice(0, MAX_CHARS)
  const cut = text.length - out.length
  return cut > 0 ? `${out}\n… ${lines.length > MAX_LINES ? `${lines.length - MAX_LINES} more lines` : `${cut} more chars`}` : out
}

/** YAML-ish view of any value: objects as `key: value`, multi-line strings as blocks. */
export function human(v: unknown, pad = ''): string {
  if (typeof v === 'string') return v.includes('\n') ? `|\n${v.replace(/^/gm, `${pad}  `)}` : v
  if (v === null || typeof v !== 'object') return String(v)
  const rows = Array.isArray(v) ? v.map(x => ['-', x] as const) : Object.entries(v).map(([k, x]) => [`${k}:`, x] as const)
  if (rows.length === 0) return Array.isArray(v) ? '[]' : '{}'
  return rows
    .map(([k, x]) => {
      if (x === null || typeof x !== 'object' || Object.keys(x).length === 0) return `${pad}${k} ${human(x, `${pad}  `)}`
      const inner = human(x, `${pad}  `)
      return k === '-' ? `${pad}- ${inner.trimStart()}` : `${pad}${k}\n${inner}`
    })
    .join('\n')
}

/** Unified-diff hunks, cut on whole lines so the result always parses as a diff. */
export function patchToDiff(hunks: readonly Hunk[], maxLines = MAX_LINES): string {
  const out: string[] = []
  let left = maxLines
  for (const h of hunks) {
    if (left <= 0) break
    const lines = h.lines.slice(0, left)
    left -= lines.length
    const body = lines.filter(l => !l.startsWith('\\'))
    const oldN = body.filter(l => !l.startsWith('+')).length
    const newN = body.filter(l => !l.startsWith('-')).length
    out.push(`@@ -${h.oldStart},${oldN} +${h.newStart},${newN} @@`, ...lines)
  }
  return out.join('\n')
}

function output(text: string | undefined): Section {
  const raw = (text ?? '').trim()
  if (raw === '') return { label: 'output', source: '(no output)' }
  if (/^[[{]/.test(raw)) {
    try {
      return { label: 'output', source: clip(human(JSON.parse(raw))), language: 'yaml' }
    } catch {}
  }
  return { label: 'output', source: clip(raw) }
}

export const rel = (path: string, cwd: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path)

function summaryOf(input: Record<string, unknown>, cwd: string): string {
  const first = Object.values(input).find(v => typeof v === 'string' && v !== '') as string | undefined
  return rel(lines(first)[0]?.slice(0, 120) ?? '', cwd)
}

const lines = (s: unknown) => (typeof s === 'string' && s !== '' ? s.replace(/\n$/, '').split('\n') : [])

/** What the model asked for, before the tool ran: the diff it proposes. */
function proposed(tool: string, input: Record<string, unknown>): Hunk[] {
  const oldL = tool === 'Edit' ? lines(input.old_string) : []
  const newL = lines(tool === 'Edit' ? input.new_string : input.content)
  const added = newL.map(l => `+${l}`)
  return [{ oldStart: oldL.length ? 1 : 0, oldLines: oldL.length, newStart: 1, newLines: newL.length, lines: [...oldL.map(l => `-${l}`), ...added] }]
}

export function describe(tool: string, input: Record<string, unknown>, res: Res | undefined, cwd: string): Shown {
  const r = (res?.result ?? {}) as Record<string, any> // ponytail: duck-typed per BuiltinToolResults
  const path = rel(String(input.file_path ?? ''), cwd)

  if (res && (res.deny !== undefined || res.isError)) {
    return { summary: path || summaryOf(input, cwd), stat: res.deny !== undefined ? 'denied' : 'error', sections: [{ label: 'error', source: clip(res.deny ?? res.text ?? '') }] }
  }

  switch (tool) {
    case 'Read': {
      if (!res) {
        const from = Number(input.offset ?? 1)
        return { summary: path, stat: input.limit ? `lines ${from}–${from + Number(input.limit) - 1}` : 'whole file', sections: [] }
      }
      if (r.type !== 'text') return { summary: path, stat: String(r.type ?? ''), sections: [output(res.text)] }
      const f = r.file
      return {
        summary: path,
        stat: `lines ${f.startLine}–${f.startLine + f.numLines - 1} of ${f.totalLines}`,
        sections: [{ label: 'read', source: clip(f.content), path: f.filePath, startLine: f.startLine }],
      }
    }
    case 'Edit':
    case 'Write': {
      const hunks: Hunk[] = r.structuredPatch?.length ? r.structuredPatch : !res || r.type === 'create' ? proposed(tool, input) : []
      const all = hunks.flatMap(h => h.lines)
      const adds = all.filter(l => l.startsWith('+')).length
      const dels = all.filter(l => l.startsWith('-')).length
      return {
        summary: path,
        stat: res ? undefined : 'proposed',
        adds,
        dels,
        sections: hunks.length ? [{ label: res ? 'changes' : 'proposed', source: patchToDiff(hunks), format: 'diff', path }] : [{ label: 'changes', source: 'no diff available' }],
      }
    }
    case 'Bash':
      return {
        summary: String(input.description ?? lines(input.command)[0] ?? ''),
        sections: [{ label: 'command', source: String(input.command ?? ''), language: 'bash' }, ...(res ? [output(res.text)] : [])],
      }
    default:
      return {
        summary: summaryOf(input, cwd),
        sections: [{ label: 'input', source: clip(human(input)), language: 'yaml' }, ...(res ? [output(res.text)] : [])],
      }
  }
}

/** The rows an MCP tool returned. A list comes as `{ result: [...] }` (structured, or as one text block holding it),
 *  as a bare array, or as one text block per row; each shape is unwrapped to the rows. */
export function mcpRows(r: { content: { text?: string }[]; structuredContent?: unknown }): any[] {
  const rows = (v: unknown): any[] => {
    if (Array.isArray(v)) return v
    const inner = (v as { result?: unknown } | null)?.result
    return Array.isArray(inner) ? inner : v === undefined || v === null ? [] : [v]
  }
  if (r.structuredContent !== undefined) return rows(r.structuredContent)
  return r.content.flatMap(b => {
    try {
      return rows(JSON.parse(b.text ?? ''))
    } catch {
      return []
    }
  })
}

/** The Activity filter Statistics' Failed row applies: failed and denied calls only. */
export const FAILED_FILTER = 'is:failed'

/** Every word of `query` appears somewhere in the call: tool, file/command, stats, status or its bodies;
 *  `is:failed` keeps the calls that failed or were denied. */
export function matches(call: Call, query: string): boolean {
  const hay = [call.tool, prettyTool(call.tool), call.summary, call.stat ?? '', call.status, ...call.sections.map(s => s.source)]
    .join('\n')
    .toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every(word => (word === FAILED_FILTER ? call.status === 'error' : hay.includes(word)))
}

/** `mcp__server__tool` → `server · tool`; built-ins unchanged. */
export const prettyTool = (tool: string) => (tool.startsWith('mcp__') ? tool.slice(5).replace('__', ' · ') : tool)

export function fmtDur(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const m = Math.floor(ms / 60_000)
  const h = Math.floor(m / 60)
  return m < 60 ? `${m}m ${Math.floor((ms % 60_000) / 1000)}s` : h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`
}

const one = (n: number) => n.toFixed(1).replace(/\.0$/, '')
export const fmtNum = (n: number) => (n >= 1e6 ? `${one(n / 1e6)}M` : n >= 1e3 ? `${one(n / 1e3)}k` : String(n))

/** `git status --porcelain=v1 -b`: the `##` branch line, then one `XY path` line per changed file. */
export function gitStatusOf(stdout: string): GitStatus {
  const [head = '', ...rest] = stdout.split('\n')
  const m = /^## (?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?: \[(.*)\])?$/.exec(head)
  const track = m?.[3] ?? ''
  return {
    branch: m?.[1] ?? '?',
    upstream: m?.[2],
    ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
    files: rest.filter(l => l.length > 3).map(l => ({ code: l.slice(0, 2), path: l.slice(3) })),
  }
}

/** A porcelain path as a file path: a rename's new name, C-style quotes dropped. */
export const gitPath = (path: string) => (path.split(' -> ').pop() ?? path).replace(/^"(.*)"$/, '$1')

/** `git diff` output from its first hunk on, the file headers dropped; '' when it has no hunk. */
export const diffBody = (out: string) => {
  const at = out.indexOf('\n@@')
  return clip(out.startsWith('@@') ? out : at < 0 ? '' : out.slice(at + 1)).replace(/\n$/, '')
}

/** A new, untracked file's text as a diff that adds every line. */
export const untrackedDiff = (text: string) => {
  const added = lines(text).map(l => `+${l}`)
  return patchToDiff([{ oldStart: 0, oldLines: 0, newStart: 1, newLines: added.length, lines: added }])
}

/** `git stash list --format=%gd%x09%s`: one `{ ref, text }` per stash, newest first. */
export const stashesOf = (stdout: string) =>
  lines(stdout).flatMap(l => {
    const [ref = '', text = ''] = l.split('\t')
    return ref.startsWith('stash@') ? [{ ref, text }] : []
  })

/** What the History tab keeps of a session: counts and its summary, without the tool calls. */
export function historyEntryOf(s: { id: string; cwd: string; prompts: Prompt[]; summary: SessionSummary; stats: Stats; now: number }): HistoryEntry {
  const st = s.stats
  return {
    id: s.id,
    cwd: s.cwd,
    startedAt: st.startedAt || s.now,
    updatedAt: s.now,
    prompts: s.prompts.at(-1)?.n ?? 0,
    firstPrompt: (s.prompts[0]?.text ?? '').split('\n')[0]?.slice(0, 120) ?? '',
    headline: (s.summary.text.split('\n')[0] ?? '').replace(/[*_#`]/g, '').trim(),
    summary: s.summary.text,
    calls: st.calls,
    failed: st.failed,
    adds: st.adds,
    dels: st.dels,
    files: Object.keys(st.byWrite ?? {}).length,
  }
}

const LIMITS: Record<string, string> = { five_hour: '5-hour limit', seven_day: 'Weekly limit', spend_limit: 'Spend limit' }
export const limitLabel = (kind: string) => LIMITS[kind] ?? kind.replace(/_/g, ' ')

/** The context meter's text: `71% context · 142k / 200k`, or the window alone before the first response. */
export const contextLine = (u: Usage) =>
  u.percent === undefined || u.tokens === undefined ? `context · ${fmtNum(u.window)} window` : `${u.percent}% context · ${fmtNum(u.tokens)} / ${fmtNum(u.window)}`

/** The session as Markdown for the Copy report button: summary, statistics, then the kept tool calls per prompt. */
export function sessionMarkdown(s: {
  where: string
  model: string
  summary: SessionSummary
  stats: Stats
  prompts: Prompt[]
  calls: Call[]
  usage: Usage | null
  git: GitStatus | null
  now: number
}): string {
  const st = s.stats
  const writes = Object.entries(st.byWrite ?? {})
  const facts = [
    `Tool calls: ${st.calls}${st.failed ? ` (${st.failed} failed)` : ''}${st.calls ? `, ${fmtDur(st.ms)} in all` : ''}`,
    `Lines: +${st.adds} −${st.dels}`,
    `Files read: ${Object.keys(st.byRead ?? {}).length}, written: ${writes.length}`,
    ...writes.map(([path, w]) => `  - \`${path}\` ×${w.n} (+${w.adds} −${w.dels})`),
    `Tokens: ${fmtNum(st.tokensIn)} in, ${fmtNum(st.tokensOut)} out`,
    s.usage ? `Context: ${contextLine(s.usage)}` : '',
    s.git ? `Git: ${s.git.branch}, ${s.git.files.length} changed file${s.git.files.length === 1 ? '' : 's'}` : '',
    st.startedAt ? `Session age: ${fmtDur(s.now - st.startedAt)}` : '',
  ].filter(Boolean)
  const mark = { done: '✓', error: '✕', running: '…' } as const
  const line = (c: Call) =>
    `- ${mark[c.status]} ${prettyTool(c.tool)}${c.summary ? ` \`${c.summary.replace(/`/g, "'")}\`` : ''}` +
    `${c.adds !== undefined ? ` +${c.adds} −${c.dels ?? 0}` : ''}${c.ms !== undefined ? ` (${fmtDur(c.ms)})` : ''}`
  const groups = [
    ...s.prompts.map(p => ({ title: `Prompt ${p.n}: “${p.text.split('\n')[0]}”`, tasks: s.calls.filter(c => c.promptId === p.id) })),
    { title: 'Earlier activity', tasks: s.calls.filter(c => !c.promptId || !s.prompts.some(p => p.id === c.promptId)) },
  ].filter(g => g.tasks.length)
  return [
    `# Claude Code session · ${s.where}`,
    s.model,
    `## Summary\n\n${s.summary.text || '(none yet)'}`,
    `## Statistics\n\n${facts.map(f => (f.startsWith('  ') ? f : `- ${f}`)).join('\n')}`,
    `## Activity (the newest ${s.calls.length} tool calls)`,
    ...groups.map(g => `### ${g.title}\n\n${[...g.tasks].reverse().map(line).join('\n')}`),
  ].join('\n\n') + '\n'
}

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined)

/** `claude auth status --json` as the panel keeps it; undefined when the text is not that JSON. */
export function accountOf(json: string, at: number): Account | undefined {
  let d: any
  try {
    d = JSON.parse(json)
  } catch {
    return undefined
  }
  if (typeof d?.authMethod !== 'string') return undefined
  return {
    method: d.loggedIn === false ? 'none' : d.authMethod,
    email: str(d.email),
    org: str(d.orgName),
    plan: str(d.subscriptionType),
    keySource: str(d.apiKeySource),
    provider: str(d.apiProvider),
    checkedAt: at,
  }
}

const PROVIDERS: Record<string, string> = { bedrock: 'Amazon Bedrock', vertex: 'Google Vertex AI', foundry: 'Microsoft Foundry', gateway: 'a gateway' }
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The account section's two lines: how the session is signed in, and on what plan. */
export function accountLines(a: Account): { login: string; plan: string } {
  const who = a.email ?? a.org
  switch (a.method) {
    case 'claude.ai':
      return { login: who ? `Claude account · ${who}` : 'Claude account', plan: a.plan ? `Claude ${cap(a.plan)}` : 'Plan not recorded' }
    case 'oauth_token':
      return { login: who ? `OAuth token · ${who}` : 'OAuth token', plan: a.plan ? `Claude ${cap(a.plan)}` : 'Subscription (plan not recorded)' }
    case 'api_key':
    case 'api_key_helper':
      return {
        login: `API key${a.keySource ? ` · ${a.keySource}` : ''}${who ? ` · ${who}` : ''}`,
        plan: 'API · pay as you go',
      }
    case 'third_party': {
      const via = a.provider ? (PROVIDERS[a.provider] ?? a.provider) : 'a cloud provider'
      return { login: `Cloud provider · ${via}`, plan: `Billed by ${via}` }
    }
    case 'none':
      return { login: 'Not signed in', plan: '—' }
    default:
      return { login: who ? `${a.method} · ${who}` : a.method, plan: a.plan ? `Claude ${cap(a.plan)}` : '—' }
  }
}

/** The mode a fornix `.sync-on` flag holds, read as fornix's hook reads it: whitespace dropped, unknown text is full. */
export const syncModeOf = (text: unknown): NonNullable<FornixServer['sync']> => {
  const t = String(text).replace(/\s/g, '')
  return t === 'readonly' || t === 'detail' ? t : 'full'
}

/** What Haiku reads to draft a commit message: the session's summary and prompt for the why, the diff for the what. */
export function commitPrompt(s: { summary: string; prompt: string; stat: string; diff: string; untracked: string[] }): string {
  return [
    s.summary ? `What this session did (its running summary):\n${s.summary}` : '',
    s.prompt ? `The latest request: ${s.prompt}` : '',
    s.stat ? `git diff --stat HEAD:\n${s.stat}` : '',
    s.untracked.length ? `New, untracked files:\n${s.untracked.join('\n')}` : '',
    `The diff (may be cut):\n${s.diff.slice(0, 12_000) || '(none)'}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** A drafted commit message without the code fence or preamble a model sometimes adds. */
export const cleanCommit = (text: string) =>
  text
    .trim()
    .replace(/^```[\w-]*\n([\s\S]*?)\n```$/, '$1')
    .replace(/^(?:here(?:'s| is) (?:a|the) commit message:?\s*\n+)/i, '')
    .trim()

/** A background task's `<task-notification>` (the message that says a subagent or command ended): its id, status and summary. */
export function taskNotificationOf(text: string): { id: string; status: string; summary?: string } | undefined {
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim()
  const id = tag('task-id')
  if (!id) return undefined
  return { id, status: tag('status') ?? 'completed', summary: tag('summary') }
}
