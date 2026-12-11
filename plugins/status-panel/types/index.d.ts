export type CallStatus = 'running' | 'done' | 'error'

/** One block of a call's body, drawn as a Code element. */
export type Section = {
  label: string
  source: string
  format?: 'diff'
  language?: string
  path?: string
  startLine?: number
}

/** A mascot made by scripts/build-mascot.py --json from a GIF the person uploaded. */
export type MascotAssets = {
  gif: string
  still: string
  width: number
  height: number
  raster: { columns: number; rows: number; frameMs: number; frames: string[] }
}

/** The Summary tab: a short running summary, rewritten after each prompt. */
export type SessionSummary = { text: string; prompt: number; updatedAt: number; isUpdating: boolean; error?: string }

/** One prompt the person sent; tasks carry its id. */
export type Prompt = {
  id: string
  n: number
  text: string
  /** The prompt's transcript row (session.append uuid): what the chat scrolls to. */
  rowId?: string
}

export type Call = {
  id: string
  tool: string
  status: CallStatus
  agentId?: string
  summary: string
  stat?: string
  adds?: number
  dels?: number
  ms?: number
  /** The prompt this task ran under (absent: before the panel saw a prompt). */
  promptId?: string
  sections: Section[]
}

/** Session-wide counters; the call list keeps only the newest 50. */
export type Stats = {
  calls: number
  failed: number
  ms: number
  adds: number
  dels: number
  subagent: number
  byTool: Record<string, number>
  tokensIn: number
  tokensOut: number
  startedAt: number
  /** Per file, relative to the working directory: times read. Absent in a session started before 0.18. */
  byRead?: Record<string, number>
  /** Per file: times edited or written, and the lines those changed. */
  byWrite?: Record<string, { n: number; adds: number; dels: number }>
  /** The three longest tool calls of the session, longest first. Absent in a session started before 0.25. */
  slowest?: { tool: string; summary: string; ms: number }[]
}

/** The live context window and the plan's rate-limit windows, from `session.measure` (`$.session.usage()`). */
export type Usage = {
  /** Input tokens of the last response; absent before the first one, or just after a compaction. */
  tokens?: number
  window: number
  percent?: number
  /** `five_hour`, `seven_day` or `spend_limit`, each with how much is used; empty off a subscription. */
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  /** What the session has cost so far, an estimate priced locally (`/cost`); absent where the host keeps no ledger. */
  cost?: { usd: number; hasUnknownPrice?: boolean }
}

/** One past session in the History tab, saved after each summary; its Markdown report is kept under `report:<id>`. */
export type HistoryEntry = {
  id: string
  cwd: string
  startedAt: number
  updatedAt: number
  prompts: number
  firstPrompt: string
  /** The summary's first line, Markdown stripped; the whole summary in `summary`. */
  headline: string
  summary: string
  calls: number
  failed: number
  adds: number
  dels: number
  files: number
}

/** `git status --porcelain=v1 -b` of the working directory; null when it is not a repo. */
export type GitStatus = {
  branch: string
  /** The branch it tracks (`origin/main`); absent when it tracks none. */
  upstream?: string
  ahead: number
  behind: number
  /** `code` is porcelain's two-letter XY status (`M `, ` M`, `??`, `R `…). */
  files: { code: string; path: string }[]
}

/** One memory as fornix's `select` returns it. */
export type FornixMemory = { id: string; ts: string; text: string; tags: string[]; score?: number }

/** A memory search typed into a server's card: what `select(query)` returned. */
export type FornixSearch = { query: string; hits: FornixMemory[]; error?: string }

/** One fornix MCP server: `fornix` for a repo of its own, `fornix-<repo>` per repo in a folder over several. */
export type FornixServer = {
  name: string
  /** Its store folder (`--directory` in .mcp.json), the `.sync-on` flag inside; absent when only its tool calls named it. */
  dir?: string
  /** 'ok': it answered; 'down': the call failed (not connected, not approved or not running). */
  state: 'unknown' | 'ok' | 'down'
  error?: string
  /** The `.sync-on` flag: absent off, "readonly" recall only, "detail" full plus a log of every prompt and tool call, anything else full; unknown without `dir`. */
  sync?: 'off' | 'full' | 'readonly' | 'detail'
  /** Whether detail mode logs this server: fornix's hook logs only the store of the folder Claude Code was opened in (`<cwd>/.fornix`). */
  logsDetail?: boolean
  scopes: { scope: string; count: number; tags: Record<string, number> }[]
  recent: FornixMemory[]
  checkedAt: number
  /** This session: memories its `select` returned, and its `write` calls. */
  recalled: number
  written: number
}

/** How Claude Code is signed in, from `claude auth status` (or the login record in .claude.json when that cannot run). */
export type Account = {
  /** `claude auth status`'s authMethod: claude.ai, oauth_token, api_key, api_key_helper, third_party, none, or a newer word. */
  method: string
  email?: string
  org?: string
  /** The subscription: pro, max, team, enterprise; absent for an API key or when the login did not record one. */
  plan?: string
  /** Where an API key comes from (ANTHROPIC_API_KEY, apiKeyHelper, /login managed key). */
  keySource?: string
  /** firstParty, bedrock, vertex, foundry, gateway… */
  provider?: string
  checkedAt: number
}

/** One task the session started: a subagent (the Agent tool, a teammate, a plugin's spawn) or a command run in the background. */
export type BgTask = {
  /** The agent's id (`$.agent.list()`, `turn.complete`'s agentId), or the shell's backgroundTaskId (TaskStop's task_id). */
  id: string
  kind: 'agent' | 'shell'
  title: string
  /** The agent type (`Explore`, `general-purpose`, `teammate`…); `shell` for a command. */
  type: string
  status: 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'killed'
  /** Started to run on its own while the turn went on (Agent's or Bash's run_in_background). */
  isBackground: boolean
  startedAt: number
  endedAt?: number
  /** What it is doing: an agent's latest progress summary, a finished task's notification summary. */
  label?: string
  /** A shell's command line. */
  command?: string
  tokens?: number
  model?: string
  /** The agent whose loop started it; absent for the main loop. */
  parentId?: string
}

export type Tab = 'summary' | 'activity' | 'agents' | 'git' | 'fornix' | 'history'

declare module 'claude-code' {
  interface PluginState {
    'status-panel': {
      calls: Call[]
      pinned: string[]
      isWorking: boolean
      query: string
      draft: string
      beat: number
      tab: Tab
      summary: SessionSummary
      limit: number
      prompts: Prompt[]
      currentPrompt: string
      mascotRev: number
      stats: Stats
      fornixServers: FornixServer[]
      fornixSearch: Record<string, FornixSearch>
      account: Account | null
      usage: Usage | null
      git: GitStatus | null
      /** What the session waits on (`permission prompt`, `input needed`…), null while it is not waiting. */
      waiting: string | null
      /** Each opened git file's diff against HEAD, by its porcelain path. */
      gitDiffs: Record<string, string>
      /** The context window by category, as /context lists it; null until the meter is opened. */
      contextParts: { name: string; tokens: number }[] | null
      history: HistoryEntry[]
      /** A commit message Haiku drafted from the working tree's diff; null when none is shown. */
      commitDraft: { text: string; isDrafting: boolean; error?: string } | null
      /** This folder's saved prompts, kept in $.store under `snippets:<cwd>`. */
      snippets: string[]
      /** The header folded into one line; kept in $.store across sessions. */
      isCompact: boolean
      /** Subagents and background commands this session started, newest first (the newest 50). */
      tasks: BgTask[]
      /** The Git tab's branches and stashes, read when it opens and after each of its actions. */
      gitMore: { branches: string[]; stashes: { ref: string; text: string }[]; remotes: string[] } | null
      /** The Git tab's last command and what it printed. */
      gitOut: { cmd: string; text: string; isOk: boolean; isRunning: boolean } | null
      /** The destructive Git action pressed once, waiting for the second press that confirms it. */
      armed: string | null
    }
  }
}
