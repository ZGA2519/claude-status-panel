import { expect, mock, test } from 'claude-code/testing'

import { accountLines, accountOf, cleanCommit, commitPrompt, contextLine, describe, fmtNum, gitStatusOf, human, matches, mcpRows, patchToDiff, sessionMarkdown, stashesOf, syncModeOf, taskNotificationOf } from './format'
import { DEFAULT_MASCOT, mascot, mascotText } from './mascot'
import type { Call, MascotAssets } from '../types'

const PANE = {
  component: 'Pane',
  requestId: 'status-panel',
  props: { title: 'Agent', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('human() renders JSON as readable key: value lines', async () => {
  expect(human({ a: 1, b: { c: 'x' }, d: ['p', { q: 1, r: 2 }], e: 'l1\nl2' })).toBe('a: 1\nb:\n  c: x\nd:\n  - p\n  - q: 1\n    r: 2\ne: |\n    l1\n    l2')
})

// a 2×1-cell mascot: ▀ top orange over bottom default, then a blank cell
const cells = (list: number[][]) => btoa(String.fromCharCode(...new Uint8Array(new Uint32Array(list.flat()).buffer)))
const PET: MascotAssets = {
  gif: 'R0lGODlh',
  still: 'iVBORw0K',
  width: 40,
  height: 30,
  raster: { columns: 2, rows: 1, frameMs: 125, frames: [cells([[0x2580, 0xd97757, 0x01000000], [0x2580, 0x01000000, 0x01000000]])] },
}

test('the mascot: the GIF while dancing, its still while idle, block art for the CLI', async () => {
  expect(mascot(true, PET)).toContain('data:image/gif;base64,R0lGODlh')
  expect(mascot(false, PET)).toContain('data:image/png;base64,iVBORw0K')
  expect(mascot(true, PET).length).toBeLessThan(131072) // Svg source limit
  expect(mascotText(0, PET)).toEqual([[{ text: '▀', color: '#d97757' }, { text: ' ' }]])
  if (DEFAULT_MASCOT) for (const f of DEFAULT_MASCOT.raster.frames) expect(atob(f).length).toBe(DEFAULT_MASCOT.raster.columns * DEFAULT_MASCOT.raster.rows * 12)
})

test('mcpRows unwraps every shape a list comes back in', async () => {
  const rows = [{ scope: 'main', count: 2 }, { scope: 'task-x', count: 1 }]
  const text = (v: unknown) => ({ type: 'text', text: JSON.stringify(v) })
  expect(mcpRows({ content: [text({ result: rows })] })).toEqual(rows) // one block holding the wrapper, as Claude Code passes fornix's
  expect(mcpRows({ content: rows.map(text), structuredContent: { result: rows } })).toEqual(rows) // fornix on the wire
  expect(mcpRows({ content: rows.map(text) })).toEqual(rows) // a block per row
  expect(mcpRows({ content: [text(rows)] })).toEqual(rows) // a bare array
  expect(mcpRows({ content: [], structuredContent: { result: [] } })).toEqual([])
  expect(mcpRows({ content: [{ text: 'not json' }] })).toEqual([])
})

test('syncModeOf reads a .sync-on flag the way fornix\'s hook does', async () => {
  expect(syncModeOf('readonly\n')).toBe('readonly')
  expect(syncModeOf(' detail \n')).toBe('detail')
  expect(syncModeOf('full\n')).toBe('full')
  expect(syncModeOf('')).toBe('full') // an empty flag is full sync
  expect(syncModeOf('something else')).toBe('full')
})

test('search matches every word anywhere in a task', async () => {
  const call = { id: '1', tool: 'mcp__srv__list', status: 'done', summary: 'src/app.ts', sections: [{ label: 'output', source: 'rows: 3' }] } as const
  expect(matches({ ...call, sections: [...call.sections] }, 'srv APP')).toBe(true)
  expect(matches({ ...call, sections: [...call.sections] }, 'rows 3')).toBe(true)
  expect(matches({ ...call, sections: [...call.sections] }, 'app missing')).toBe(false)
})

test('the Fornix tab lists each fornix-<repo> server of .mcp.json with its sync flag, store and session counts', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  const server = (dir: string) => ({ command: 'uv', args: ['run', '--directory', dir, 'python', '-m', 'context_store.server', 'mcp'] })
  const mcpJson = { mcpServers: { 'fornix-api': server('/w/api/.fornix'), 'fornix-web': server('/w/web/.fornix'), other: { command: 'x' } } }
  on('fs.read', ($, e) =>
    e.path.endsWith('.mcp.json') ? { value: JSON.stringify(mcpJson) } : e.path === '/w/api/.fornix/.sync-on'
        ? { value: 'readonly\n' }
        : e.path === '/w/web/.fornix/.sync-on'
          ? { value: 'detail\n' }
          : { deny: 'ENOENT' },
  )
  const block = (v: unknown) => ({ value: { content: [{ type: 'text', text: JSON.stringify({ result: v }) }], isError: false } })
  on('mcp.call', ($, e) =>
    e.server !== 'fornix-api'
      ? { deny: `No MCP server named "${e.server}"` }
      : e.tool === 'scopes'
        ? block([{ scope: 'main', count: 3, tags: { auth: 2, decision: 1 } }])
        : block([{ id: 'a1', ts: '2026-10-19T07:00:00+00:00', text: 'Session tokens are refreshed by the gateway', tags: ['auth'], source: '' }]),
  )
  on('tool.call', ($, e) => ({ result: {}, text: String(e.tool).endsWith('__select') ? JSON.stringify([{ id: 'a1' }, { id: 'b2' }]) : '{"id": "c3"}' }))
  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  await tools.call({ tool: 'mcp__fornix-api__select', query: 'auth', k: 6 })
  await tools.call({ tool: 'mcp__fornix-api__write', text: 'Use the gateway for refresh' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'status-panel', surface, ...PANE })
    await ui.press({ key: 'tab-fornix' })
    await ui.press({ key: 'fornix-refresh' })
    const card = async (name: string) => (await ui.find({ type: 'Box', key: `fornix-${name}-card` }))?.text ?? ''
    expect(await card('fornix-api')).toMatch(/fornix-api.* CONNECTED .*3 in 1 scope.*2 recalled · 1 written/)
    expect(await card('fornix-web')).toMatch(/fornix-web.* UNREACHABLE .*0 recalled · 0 written.*No MCP server named "fornix-web"/)
    const variant = async (key: string) => (await ui.find({ type: 'Button', key }))?.props.variant
    expect(await variant('fornix-fornix-api-sync-readonly')).toBe('primary') // each card reads its own flag
    expect(await variant('fornix-fornix-web-sync-detail')).toBe('primary')
    expect(await card('fornix-web')).toMatch(/Detail log.*not logged: fornix logs only a repo opened on its own/) // a fornix-<repo> store has no log
    expect(await card('fornix-api')).not.toMatch(/Detail log/)
    expect(await ui.find({ type: 'Button', key: 'fornix-other' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: 'Session tokens are refreshed by the gateway' })).toBeUndefined() // two servers: closed
    await ui.press({ key: 'fornix-fornix-api' })
    expect(await ui.find({ type: 'Text', text: 'Session tokens are refreshed by the gateway' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '#auth' })).toBeDefined()
    await ui.press({ key: 'fornix-fornix-api' }) // closed again: open/closed is session state shared by surfaces
    await ui.press({ key: 'tab-summary' })
    await ui.unmount()
  }
})

test('a server card flips sync through the .sync-on flag and searches its memories', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  const mcpJson = { mcpServers: { fornix: { command: 'uv', args: ['run', '--directory', '.fornix', 'python', '-m', 'context_store.server', 'mcp'] } } }
  let flag: string | undefined = 'full\n'
  on('fs.read', ($, e) =>
    e.path.endsWith('.mcp.json') ? { value: JSON.stringify(mcpJson) } : flag !== undefined && e.path.endsWith('.fornix/.sync-on') ? { value: flag } : { deny: 'ENOENT' },
  )
  const writes: string[] = []
  on('fs.write', ($, e) => {
    writes.push(`${e.path}=${e.text}`)
    flag = e.text
    return { value: undefined }
  })
  const runs: string[][] = []
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    flag = undefined
    return { value: { exitCode: 0, stdout: '', stderr: '' } } as never
  })
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const block = (v: unknown) => ({ value: { content: [{ type: 'text', text: JSON.stringify(v) }], isError: false } })
  on('mcp.call', ($, e) =>
    e.tool === 'scopes'
      ? block([{ scope: 'main', count: 2, tags: {} }, { scope: 'detail', count: 4, tags: { detail: 4 } }])
      : e.args.query
        ? block([{ id: 'm2', ts: '2026-10-01T00:00:00+00:00', text: 'Payments retry twice', tags: ['payments'], source: '', score: 0.834 }])
        : block([{ id: 'm1', ts: '2026-10-19T00:00:00+00:00', text: 'Newest note', tags: [], source: '' }]),
  )
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-fornix' })
  await ui.press({ key: 'fornix-refresh' })
  const variant = async (key: string) => (await ui.find({ type: 'Button', key }))?.props.variant
  expect(await variant('fornix-fornix-sync-full')).toBe('primary')
  expect(await ui.find({ type: 'Text', text: 'Newest note' })).toBeDefined() // a lone server's card opens by itself

  await ui.press({ key: 'fornix-fornix-sync-off' })
  expect(runs).toEqual([['rm', '-f', '/w/.fornix/.sync-on']])
  expect(await variant('fornix-fornix-sync-off')).toBe('primary')
  expect(toasts.at(-1)).toMatch(/sync off\. Nothing was flushed/) // off from full skips the skill's final flush
  await ui.press({ key: 'fornix-fornix-sync-readonly' })
  expect(writes).toEqual(['/w/.fornix/.sync-on=readonly\n'])
  expect(await variant('fornix-fornix-sync-readonly')).toBe('primary')
  await ui.press({ key: 'fornix-fornix-sync-detail' })
  expect(writes.at(-1)).toBe('/w/.fornix/.sync-on=detail\n')
  expect(await variant('fornix-fornix-sync-detail')).toBe('primary')
  expect(toasts.at(-1)).toMatch(/fornix: sync on in detail mode, logging every prompt and tool call/)
  await ui.press({ key: 'fornix-refresh' }) // the flag reads back as detail, with the log's size
  expect(await variant('fornix-fornix-sync-detail')).toBe('primary')
  expect((await ui.find({ type: 'Box', key: 'fornix-fornix-card' }))?.text).toMatch(/Detail log.*4 actions logged/)
  await ui.press({ key: 'fornix-fornix-sync-off' })
  expect(toasts.at(-1)).toMatch(/sync off\. Nothing was flushed/) // detail is full plus a log, so off skips the flush too
  await ui.press({ key: 'fornix-fornix-sync-readonly' })

  for (const ch of 'retry') await ui.key({ key: ch, in: 'fornix-fornix-search' })
  await ui.key({ key: 'return', in: 'fornix-fornix-search' })
  expect(await ui.find({ type: 'Text', text: /MATCHES FOR “retry” · 1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Payments retry twice' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /score 0\.83 #payments/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Newest note' })).toBeUndefined()
  await ui.press({ key: 'sb-clear' })
  expect(await ui.find({ type: 'Text', text: 'Newest note' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /MATCHES FOR/ })).toBeUndefined()
  await ui.unmount()
})

test('the Fornix tab says when no fornix server is set up, and lists one once its tools are called', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT: no such file' }))
  on('mcp.call', ($, e) => ({ deny: `No MCP server named "${e.server}"` }))
  on('tool.call', () => ({ result: {}, text: '[]' }))
  const runs: string[][] = []
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    return { value: { exitCode: 1, stdout: '', stderr: 'sh: uvx: not found' } } as never
  })
  on('env.get', () => ({ value: '/home/u' }))
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-fornix' })
  await ui.press({ key: 'fornix-refresh' })
  expect(await ui.find({ type: 'Text', text: /No fornix server in this folder/ })).toBeDefined()

  await ui.press({ key: 'fornix-init' })
  expect(runs).toEqual([['sh', '-c', 'cd "$1" && uvx fornix setup -y', 'sh', '/p']])
  expect(toasts.at(-1)).toBe('Could not set up fornix: sh: uvx: not found')
  await ui.press({ key: 'fornix-set-root' })
  expect(runs.at(-1)).toEqual(['sh', '-c', 'cd "$1" && .fornix/setup.sh --set-root', 'sh', '/p'])

  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  await tools.call({ tool: 'mcp__fornix-pmo__select', query: '' })
  await ui.press({ key: 'fornix-refresh' })
  expect(await ui.find({ type: 'Text', text: /No fornix server in this folder/ })).toBeUndefined()
  expect((await ui.find({ type: 'Box', key: 'fornix-fornix-pmo-card' }))?.text).toMatch(/fornix-pmo.* UNREACHABLE /)
  expect(await ui.find({ type: 'Button', key: 'tab-fornix' })).toBeDefined()
  await ui.unmount()
})

test('Activity shows the last prompt\'s tasks and loads one earlier prompt per press', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 2 }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  const turn = $.turn as unknown as { start: (input: object) => Promise<unknown> }

  await turn.start({ text: 'fix the login bug', turnId: 't1' })
  for (let n = 1; n <= 2; n++) await tools.call({ tool: 'mcp__srv__ping', n: `first ${n}` })
  await turn.start({ text: 'now add tests', turnId: 't2' })
  for (let n = 1; n <= 3; n++) await tools.call({ tool: 'mcp__srv__ping', n: `second ${n}` })
  await turn.start({ text: '', turnId: 't3' }) // a continuation joins the prompt before
  await turn.start({ text: 'explore the repo', turnId: 's1', agentId: 'a1' }) // a subagent's turn is no prompt
  await tools.call({ tool: 'mcp__srv__ping', n: 'second 4' })

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-activity' })
  const rows = async () => (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('toggle-')).length
  expect(await rows()).toBe(4)
  expect(await ui.find({ type: 'Text', text: '💬 Prompt 2' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '“now add tests”' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '💬 Prompt 1' })).toBeUndefined()
  await ui.press({ key: 'load-more' })
  expect(await rows()).toBe(6)
  expect(await ui.find({ type: 'Text', text: '💬 Prompt 1' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'load-more' })).toBeUndefined()
  await ui.unmount()
})

test('the Summary tab shows a short session summary written by a small model', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  let asked = ''
  on('model.complete', ($, e) => {
    asked = e.prompt
    return { value: { isAnswered: true, text: '**Built a status panel**\n- added tabs', usage: {} } } as never
  })
  const turn = $.turn as unknown as { start: (input: object) => Promise<unknown> }
  await turn.start({ text: 'add tabs', turnId: 't1' })

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  expect(await ui.find({ type: 'Text', text: /appears here after each prompt/ })).toBeDefined()
  // the statistics sit under the summary, in the same tab
  expect(await ui.find({ type: 'Button', key: 'tab-stats' })).toBeUndefined()
  for (const key of ['stats-read', 'stats-written', 'stats-tools']) expect(await ui.find({ type: 'Button', key })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'SESSION' })).toBeDefined()
  await ui.press({ key: 'summary-refresh' })
  expect((await ui.findAll({ type: 'Markdown' })).some(m => String(m.props.text).includes('Built a status panel'))).toBe(true)
  expect(asked).toContain('Latest prompt (#1): add tabs')
  expect(await ui.find({ type: 'Text', text: /after prompt 1/ })).toBeDefined()
  await ui.unmount()
})

test('a prompt heading scrolls the chat to where that prompt was sent', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(String((e as { text?: unknown }).text))
    return { value: undefined } as never
  })
  const raise = $ as unknown as {
    session: { append: (input: object) => Promise<unknown> }
    turn: { start: (input: object) => Promise<unknown> }
    tool: { call: (input: object) => Promise<unknown> }
  }
  await raise.session.append({ door: 'prompt', uuid: 'row-42', origin: { kind: 'person' }, message: { type: 'user', role: 'user', content: [{ type: 'text', text: 'fix it' }] } })
  await raise.turn.start({ text: 'fix it', turnId: 't1' })
  await raise.tool.call({ tool: 'mcp__srv__ping', n: 'one' })

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-activity' })
  await ui.press({ key: 'prompt-t1' })
  // the kit draws no chat, so the scroll itself cannot land here; what matters is the prompt knew its row
  expect(toasts.some(t => t.includes('before the panel could link it'))).toBe(false)
  expect(toasts.some(t => t.includes('scroll to prompt 1'))).toBe(true)
  await ui.unmount()
})

test('patchToDiff cuts on whole lines and keeps hunk headers valid', async () => {
  const diff = patchToDiff([{ oldStart: 3, oldLines: 2, newStart: 3, newLines: 3, lines: ['-a', '+b', '+c', ' d'] }], 3)
  expect(diff).toBe('@@ -3,1 +3,2 @@\n-a\n+b\n+c')
})

test('Edit shows a proposed diff while running and counts adds/dels', async () => {
  const shown = describe('Edit', { file_path: '/p/x.ts', old_string: 'a', new_string: 'b\nc' }, undefined, '/p')
  expect(shown.summary).toBe('x.ts')
  expect([shown.stat, shown.adds, shown.dels]).toEqual(['proposed', 2, 1])
  expect(shown.sections[0]?.format).toBe('diff')
})

test('the pane lists calls newest first with diffs and readable output', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 2 }))
  on('tool.call', ($, e) =>
    e.tool === 'Edit'
      ? { result: { filePath: '/p/x.ts', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] }] }, text: 'ok' }
      : { result: {}, text: '{"rows":[{"id":1}]}' },
  )
  // the connected MCP tools make $.tool.call's input union too deep for tsc here
  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  await tools.call({ tool: 'Edit', file_path: '/p/x.ts', old_string: 'old', new_string: 'new' })
  await tools.call({ tool: 'mcp__srv__list', q: 'all' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'status-panel', surface, ...PANE })
    await ui.press({ key: 'tab-activity' })
    const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('toggle-'))
    expect(rows[0]?.text).toContain('srv · list')
    expect(rows[1]?.text).toContain('Edit')
    expect(await ui.find({ type: 'Text', text: '+1' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '−1' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /DONE/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'CHANGES' })).toBeUndefined() // statistics have their own tab
    await ui.press({ key: 'tab-summary' })
    expect(await ui.find({ type: 'Button', key: 'stats-written' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'SESSION' })).toBeDefined()
    // no card repeats another: lines changed sit on FILES WRITTEN, tool use on TOOL CALLS
    for (const gone of ['CHANGES', 'TOOLS', 'Most used', 'Lines added']) expect(await ui.find({ type: 'Text', text: gone })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: '+1' })).toBeDefined() // lines added, beside the files-written count
    expect(await ui.find({ type: 'Text', text: /^srv · list$/ })).toBeUndefined() // the per-tool list stays closed until pressed
    expect(await ui.find({ type: 'Text', text: 'claude-test' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /idle · waiting/ })).toBeDefined()
    await ui.press({ key: 'tab-activity' })
    const hasMcpRow = async () => (await ui.findAll({ type: 'Button' })).some(b => b.text.includes('srv · list'))
    // the full-width search box is a Client: type into it key by key
    const type = async (text: string) => {
      for (const ch of text) await ui.key({ key: ch, in: 'search' })
    }
    await type('x.ts')
    expect(await hasMcpRow()).toBe(true) // typing alone does not filter
    expect(await ui.find({ type: 'Text', text: /x\.ts/, in: 'search' })).toBeDefined() // what was typed shows in the box
    await ui.press({ key: 'sb-go' })
    expect(await ui.find({ type: 'Text', text: /1 of 2 tasks match/ })).toBeDefined()
    expect(await hasMcpRow()).toBe(false)
    await ui.press({ key: 'sb-clear' })
    expect(await hasMcpRow()).toBe(true)
    await type('srv')
    await ui.key({ key: 'return', in: 'search' }) // Enter searches too
    expect(await ui.find({ type: 'Text', text: /1 of 2 tasks match/ })).toBeDefined()
    await ui.press({ key: 'sb-clear' })
    if (surface === 'terminal') expect(!!(await ui.find({ type: 'Text', text: /▀/ }))).toBe(!!DEFAULT_MASCOT) // the default mascot as text, or none
    expect(await ui.find({ type: 'Button', key: 'open-cwd' })).toBeDefined() // the working directory is clickable
    const top = rows[0]?.key ?? ''
    const sections = async () => (await ui.findAll({ type: 'Code' })).length
    const before = await sections()
    await ui.press({ key: top }) // the newest task closes on a click…
    expect(await sections()).toBeLessThan(before)
    await ui.press({ key: top }) // …and opens again
    expect(await sections()).toBe(before)
    expect(await ui.find({ type: 'Button', key: 'mascot-upload' })).toBeDefined() // always visible under "Claude"
    if (surface === 'desktop') expect((await ui.findAll({ type: 'Svg' })).some(svg => svg.props.alt === 'Your mascot, idle')).toBe(!!DEFAULT_MASCOT)
    expect(await ui.find({ type: 'Code', text: /rows:\n {2}- id: 1/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the statistics tiles open what was read, written and called, and how often', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('tool.call', ($, e) =>
    e.tool === 'Edit'
      ? { result: { filePath: '/p/x.ts', structuredPatch: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-old', '+new', '+more'] }] }, text: 'ok' }
      : { result: {}, text: 'ok' },
  )
  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  await tools.call({ tool: 'Read', file_path: '/p/src/a.ts' })
  await tools.call({ tool: 'Read', file_path: '/p/src/a.ts' })
  await tools.call({ tool: 'Read', file_path: '/p/b.md' })
  await tools.call({ tool: 'Edit', file_path: '/p/x.ts', old_string: 'old', new_string: 'new\nmore' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'status-panel', surface, ...PANE })
    await ui.press({ key: 'tab-summary' })
    expect(await ui.find({ type: 'Text', text: /^src\/a\.ts$/ })).toBeUndefined() // closed until pressed
    expect(await ui.find({ type: 'Text', text: 'Slowest' })).toBeDefined() // the longest calls, each with its file or command
    await ui.press({ key: 'stats-read' })
    const reads = await ui.findAll({ type: 'Text', text: /^(src\/a\.ts|b\.md)$/ })
    expect(reads.map(t => t.text)).toEqual(['src/a.ts', 'b.md']) // relative to the working directory, most read first
    expect(await ui.find({ type: 'Text', text: '×2' })).toBeDefined()
    await ui.press({ key: 'stats-written' })
    expect(await ui.find({ type: 'Text', text: 'x.ts' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '+2' })).toBeDefined()
    await ui.press({ key: 'stats-tools' })
    expect((await ui.findAll({ type: 'Text', text: /^Read$/ })).length).toBe(1) // one list of tools, no Most used beside it
    for (const k of ['stats-read', 'stats-written', 'stats-tools']) await ui.press({ key: k }) // closed again: shared by surfaces
    expect(await ui.find({ type: 'Text', text: /^src\/a\.ts$/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('accountOf reads `claude auth status --json`, and accountLines names the login and plan', async () => {
  const pro = accountOf(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'a@b.co', orgName: 'Acme', subscriptionType: 'max' }), 5)
  expect(pro).toEqual({ method: 'claude.ai', email: 'a@b.co', org: 'Acme', plan: 'max', keySource: undefined, provider: 'firstParty', checkedAt: 5 })
  expect(accountLines(pro!)).toEqual({ login: 'Claude account · a@b.co', plan: 'Claude Max' })
  const key = accountOf(JSON.stringify({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' }), 0)!
  expect(accountLines(key)).toEqual({ login: 'API key · ANTHROPIC_API_KEY', plan: 'API · pay as you go' })
  expect(accountLines(accountOf('{"loggedIn":true,"authMethod":"third_party","apiProvider":"bedrock"}', 0)!).login).toBe('Cloud provider · Amazon Bedrock')
  expect(accountLines(accountOf('{"loggedIn":false,"authMethod":"none"}', 0)!).login).toBe('Not signed in')
  expect(accountOf('not json', 0)).toBeUndefined()
})

test('the pane shows the signed-in account under the working directory', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  const status = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', email: 'me@example.com', orgName: 'Me', subscriptionType: 'pro' }
  on('process.run', ($, e) =>
    e.argv[0] === 'claude' ? ({ value: { exitCode: 0, stdout: JSON.stringify(status), stderr: '' } } as never) : ({ deny: 'no' } as never),
  )
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'status-panel', surface, ...PANE })
    await ui.press({ key: 'account-refresh' })
    const box = (await ui.find({ type: 'Box', key: 'account' }))?.text ?? ''
    expect(box).toMatch(/SIGNED IN AS.*Claude account · me@example\.com.*Plan.*Claude Pro/s)
    await ui.unmount()
  }
})

test('gitStatusOf reads porcelain status, is:failed keeps failed calls, and the report is Markdown', async () => {
  expect(gitStatusOf('## main...origin/main [ahead 2, behind 1]\n M src/a.ts\nA  b.ts\n?? notes/\n')).toEqual({
    branch: 'main',
    upstream: 'origin/main',
    ahead: 2,
    behind: 1,
    files: [{ code: ' M', path: 'src/a.ts' }, { code: 'A ', path: 'b.ts' }, { code: '??', path: 'notes/' }],
  })
  expect(gitStatusOf('## No commits yet on dev\n')).toEqual({ branch: 'dev', ahead: 0, behind: 0, files: [] })
  expect(gitStatusOf('## feature-x\n')).toMatchObject({ branch: 'feature-x', ahead: 0 })

  const ok: Call = { id: '1', tool: 'Bash', status: 'done', summary: 'echo error', sections: [] }
  const bad: Call = { ...ok, id: '2', status: 'error', summary: 'npm test' }
  expect([ok, bad].filter(c => matches(c, 'is:failed')).map(c => c.id)).toEqual(['2'])
  expect([ok, bad].filter(c => matches(c, 'is:failed npm')).map(c => c.id)).toEqual(['2'])

  expect(fmtNum(142_000)).toBe('142k')
  expect(fmtNum(1_250)).toBe('1.3k')
  expect(contextLine({ tokens: 142_000, window: 200_000, percent: 71, limits: [] })).toBe('71% context · 142k / 200k')
  expect(contextLine({ window: 200_000, limits: [] })).toBe('context · 200k window')

  const md = sessionMarkdown({
    where: '~/app',
    model: 'claude-test',
    summary: { text: '**Fixed login**', prompt: 1, updatedAt: 0, isUpdating: false },
    stats: { calls: 2, failed: 1, ms: 3000, adds: 2, dels: 1, subagent: 0, byTool: {}, tokensIn: 0, tokensOut: 0, startedAt: 0, byWrite: { 'a.ts': { n: 1, adds: 2, dels: 1 } } },
    prompts: [{ id: 't1', n: 1, text: 'fix login\nplease' }],
    calls: [{ ...bad, promptId: 't1', ms: 2000 }, { ...ok, promptId: 't1', ms: 1000 }], // newest first, as kept
    usage: null,
    git: null,
    now: 0,
  })
  expect(md).toContain('# Claude Code session · ~/app')
  expect(md).toContain('## Summary\n\n**Fixed login**')
  expect(md).toContain('- Tool calls: 2 (1 failed), 3.0s in all')
  expect(md).toContain('  - `a.ts` ×1 (+2 −1)')
  expect(md).toContain('### Prompt 1: “fix login”\n\n- ✓ Bash `echo error` (1.0s)\n- ✕ Bash `npm test` (2.0s)') // oldest first
})

test('the header meters the context window, the account card the plan limits, and Compact shows near full', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-11T10:00:00Z') })
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('process.run', ($, e) =>
    e.argv[0] === 'claude' ? ({ value: { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai","email":"me@example.com","subscriptionType":"max"}', stderr: '' } } as never) : ({ deny: 'no' } as never),
  )
  on('session.measure', ($, e) => ({ changed: e.changed }))
  let compacted = 0
  on('session.compact', () => {
    compacted++
    return { messages: [{ role: 'user', text: 'summary', toolUses: [] }] } as never
  })
  const session = ($ as unknown as { session: { measure: (input: object) => Promise<unknown> } }).session
  const measure = (percent: number) =>
    session.measure({
      context: { tokens: percent * 2000, window: 200_000, percent },
      rateLimits: [{ kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-12-11T12:30:00Z' }],
      changed: ['context', 'rateLimits'],
    })
  await measure(40)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'status-panel', surface, ...PANE })
    await ui.press({ key: 'account-refresh' })
    expect((await ui.find({ type: 'Box', key: 'context' }))?.text).toMatch(/40% context · 80k \/ 200k/)
    expect((await ui.find({ type: 'Box', key: 'account' }))?.text).toMatch(/5-hour limit.*23\.5% used · resets in 2h 30m/s)
    expect(await ui.find({ type: 'Button', key: 'compact' })).toBeUndefined()
    await ui.unmount()
  }
  await measure(85)
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'compact' })
  expect(compacted).toBe(1)
  await ui.unmount()
})

test('the working directory card shows git status and lists the changed files', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  let status = '## main...origin/main [ahead 1]\n M src/a.ts\n?? new.md\n'
  on('process.run', ($, e) =>
    e.argv[0] === 'git' ? ({ value: { exitCode: 0, stdout: status, stderr: '' } } as never) : ({ deny: 'no' } as never),
  )
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  await tools.call({ tool: 'Edit', file_path: '/w/src/a.ts', old_string: 'a', new_string: 'b' }) // an edit re-reads git
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'git-refresh' })
  expect((await ui.find({ type: 'Box', key: 'git' }))?.text).toMatch(/⎇ main.*↑1.*1 changed · 1 untracked ▸/s)
  await ui.press({ key: 'git-toggle' })
  expect(await ui.find({ type: 'Text', text: 'src/a.ts' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'new.md' })).toBeDefined()

  status = '## main...origin/main [ahead 2]\n'
  await tools.call({ tool: 'Bash', command: 'git commit -am x' }) // a command that may change the tree re-reads it
  expect((await ui.find({ type: 'Box', key: 'git' }))?.text).toMatch(/↑2.*clean/s)
  await ui.unmount()
})

test('Failed opens Activity on the failed calls; a long turn notifies; Copy report puts the session on the clipboard', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', ($, e) => (String(e.tool).endsWith('boom') ? { result: {}, isError: true, text: 'it broke' } : { result: {}, text: 'ok' }) as never)
  const notes: string[] = []
  on('ui.notify', ($, e) => {
    notes.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } } as never
  })
  let copied = ''
  on('ui.copy', ($, e) => {
    copied = e.text
    return { value: { isCopied: true } } as never
  })
  const raise = $ as unknown as {
    turn: { start: (input: object) => Promise<unknown>; complete: (input: object) => Promise<unknown> }
    tool: { call: (input: object) => Promise<unknown> }
  }
  await raise.turn.start({ text: 'ship it', turnId: 't1' })
  await raise.tool.call({ tool: 'mcp__srv__ping', n: 'fine' })
  await raise.tool.call({ tool: 'mcp__srv__boom', n: 'bad' })
  await raise.turn.complete({ answer: '', durationMs: 5_000, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(notes).toEqual([]) // a short turn stays quiet
  await raise.turn.start({ text: 'and the docs', turnId: 't2' })
  await raise.tool.call({ tool: 'mcp__srv__ping', n: 'fine again' })
  await raise.turn.complete({ answer: '', durationMs: 252_000, isAborted: false, turnId: 't2', reason: 'answer' })
  expect(notes).toEqual(['Done after 4m 12s · “and the docs”'])
  await raise.turn.complete({ answer: '', durationMs: 252_000, isAborted: true, turnId: 't2', reason: 'aborted' })
  expect(notes.length).toBe(1) // an interrupt: its person is already here

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-summary' })
  await ui.press({ key: 'stats-failed' })
  const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('toggle-'))
  expect(rows.length).toBe(1) // across both prompts, only the failed call
  expect(await ui.find({ type: 'Text', text: /1 of 3 tasks match “is:failed”/ })).toBeDefined()

  await ui.press({ key: 'tab-summary' })
  await ui.press({ key: 'export' })
  expect(copied).toContain('## Statistics')
  expect(copied).toContain('### Prompt 1: “ship it”')
  expect(copied).toContain('- ✕ srv · boom `bad`')
  await ui.unmount()
})

test('waiting on the person shows in the header, and a notification follows after half a minute', async ($, on) => {
  const clock = mock.clock(on)
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('session.state', ($, e) => ({ status: e.status }))
  const notes: string[] = []
  const cancelled: string[] = []
  on('ui.notify', ($, e) => {
    notes.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } } as never
  })
  on('ui.cancelNotify', ($, e) => {
    cancelled.push(String((e as { key?: unknown }).key))
    return { value: { isSent: true } } as never
  })
  const session = ($ as unknown as { session: { state: (input: object) => Promise<unknown> } }).session
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })

  await session.state({ status: 'waiting', waitingFor: 'permission prompt' })
  expect(await ui.find({ type: 'Text', text: /⏸ waiting on you · permission prompt/ })).toBeDefined()
  await clock.advance(10_000)
  expect(notes).toEqual([]) // a quick answer needs no notification
  await session.state({ status: 'busy' })
  expect(cancelled).toEqual(['waiting'])
  expect(await ui.find({ type: 'Text', text: /waiting on you/ })).toBeUndefined()
  await clock.advance(30_000)
  expect(notes).toEqual([]) // the timer went with the wait

  await session.state({ status: 'waiting', waitingFor: 'input needed' })
  await clock.advance(30_000)
  expect(notes).toEqual(['Claude is waiting for your answer'])
  await ui.unmount()
})

test('a changed file opens its diff against HEAD; a new file shows every line added', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', ($, e) => (e.path.endsWith('new.md') ? { value: 'hello\nworld\n' } : { deny: 'ENOENT' }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  const runs: string[][] = []
  on('process.run', ($, e) => {
    runs.push([...e.argv])
    const out =
      e.argv[1] === 'status'
        ? '## main\n M src/a.ts\n?? new.md\n'
        : 'diff --git a/src/a.ts b/src/a.ts\nindex 1..2 100644\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n'
    return { value: { exitCode: 0, stdout: out, stderr: '' } } as never
  })
  const tools = $.tool as unknown as { call: (input: object) => Promise<unknown> }
  await tools.call({ tool: 'Bash', command: 'ls' })
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'git-toggle' })
  await ui.press({ key: 'git-file-src/a.ts' })
  expect(runs.at(-1)).toEqual(['git', 'diff', 'HEAD', '--', 'src/a.ts'])
  const code = await ui.find({ type: 'Code' })
  expect(code?.props.source).toBe('@@ -1 +1 @@\n-old\n+new') // file headers dropped
  expect(code?.props.format).toBe('diff')
  await ui.press({ key: 'git-file-new.md' })
  expect((await ui.findAll({ type: 'Code' })).map(c => c.props.source)).toContain('@@ -0,0 +1,2 @@\n+hello\n+world')
  await ui.press({ key: 'git-file-src/a.ts' }) // closed again
  expect((await ui.findAll({ type: 'Code' })).length).toBe(1)
  await ui.unmount()
})

test('the context meter opens a breakdown by category; plan limits alert once per level; API accounts see a cost estimate', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('process.run', ($, e) =>
    e.argv[0] === 'claude'
      ? ({ value: { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"api_key","apiKeySource":"ANTHROPIC_API_KEY","email":"me@example.com"}', stderr: '' } } as never)
      : ({ deny: 'no' } as never),
  )
  const row = (id: string, name: string, tokens: number, isDeferred = false) => ({ id, name, tokens, color: 'text', isDeferred, kind: 'fixed' })
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      rateLimits: [],
      context: {
        tokens: 60_000,
        window: 200_000,
        percent: 30,
        breakdown: {
          categories: [row('system_prompt', 'System prompt', 3_000), row('mcp_tools', 'MCP tools', 25_000), row('messages', 'Messages', 32_000), row('mcp_tools_deferred', 'MCP tools (deferred)', 9_000, true), row('free_space', 'Free space', 140_000)],
          totalTokens: 60_000,
          maxTokens: 200_000,
          rawMaxTokens: 200_000,
          autocompactSource: 'model-default',
          percentage: 30,
          gridRows: [],
          model: 'claude-test',
        },
      },
    },
  }) as never)
  const notes: string[] = []
  on('ui.notify', ($, e) => {
    notes.push(e.text)
    return { value: { isSent: true, channel: 'terminal_bell' } } as never
  })
  const session = ($ as unknown as { session: { measure: (input: object) => Promise<unknown> } }).session
  const measure = (percentUsed: number) =>
    session.measure({
      context: { tokens: 60_000, window: 200_000, percent: 30 },
      rateLimits: [{ kind: 'seven_day', percentUsed }],
      cost: { usd: 1.234 },
      changed: ['context', 'rateLimits', 'cost'],
    })
  for (const p of [50, 85, 86, 96]) await measure(p)
  expect(notes).toEqual(['Weekly limit: 85% used', 'Weekly limit: 96% used'])

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'context-toggle' })
  const parts = (await ui.find({ type: 'Box', key: 'context-parts' }))?.text ?? ''
  expect(parts).toMatch(/Messages.*32k.*MCP tools.*25k.*System prompt.*3k/s) // largest first
  expect(parts).not.toMatch(/Free space|deferred/)
  await ui.press({ key: 'account-refresh' })
  expect((await ui.find({ type: 'Box', key: 'account' }))?.text).toMatch(/Cost so far.*~\$1\.23.*estimate/s)
  await ui.unmount()
})

test('History keeps each session after its summary and lists earlier ones of the folder', async ($, on) => {
  mock.clock(on)
  const past = { id: 's1', cwd: '/p', startedAt: 0, updatedAt: 0, prompts: 3, firstPrompt: 'set up CI', headline: 'Set up CI', summary: '**Set up CI**\n- added a workflow', calls: 9, failed: 1, adds: 40, dels: 2, files: 2 }
  const store = new Map<string, unknown>([['history', [past]], ['report:s1', '# Claude Code session · ~/p\n']])
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => (store.set(e.key, e.value), { value: undefined }))
  on('store.delete', ($, e) => (store.delete(e.key), { value: undefined }))
  on('session.id', () => ({ value: 's2' }))
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('model.complete', () => ({ value: { isAnswered: true, text: '**Fixed login**\n- one bug', usage: {} } }) as never)
  let copied = ''
  on('ui.copy', ($, e) => {
    copied = e.text
    return { value: { isCopied: true } } as never
  })
  on('ui.toast', () => ({ value: undefined }))
  const turn = $.turn as unknown as { start: (input: object) => Promise<unknown> }
  await turn.start({ text: 'fix the login', turnId: 't1' })

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'summary-refresh' }) // a summary saves the session
  await ui.press({ key: 'tab-history' })
  expect(await ui.find({ type: 'Text', text: /1 earlier session in this folder/ })).toBeDefined() // this one is left out
  expect(await ui.find({ type: 'Text', text: 'Set up CI' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /3 prompts · 9 tool calls \(1 failed\) · 2 files \+40 −2/ })).toBeDefined()
  await ui.press({ key: 'history-s1' })
  expect((await ui.findAll({ type: 'Markdown' })).some(m => String(m.props.text).includes('added a workflow'))).toBe(true)
  await ui.press({ key: 'history-s1-copy' })
  expect(copied).toBe('# Claude Code session · ~/p\n')

  const saved = store.get('history') as { id: string; headline: string; firstPrompt: string }[]
  expect(saved.map(h => h.id)).toEqual(['s2', 's1']) // newest first
  expect(saved[0]).toMatchObject({ headline: 'Fixed login', firstPrompt: 'fix the login' })
  expect(String(store.get('report:s2'))).toContain('## Summary\n\n**Fixed login**')
  await ui.unmount()
})

test('the Git tab stages, commits with a drafted message, pushes, stashes and switches branches', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('ui.toast', () => ({ value: undefined }))
  let status = '## main\n M src/login.ts\n?? src/retry.ts\n'
  const runs: { argv: string[]; stdin?: string }[] = []
  on('process.run', ($, e) => {
    const [, cmd, flag] = e.argv
    if (cmd !== 'status') runs.push({ argv: e.argv.slice(1), stdin: e.init?.stdin })
    const out =
      cmd === 'status' ? status
      : cmd === 'branch' ? 'main\nfeature\n'
      : cmd === 'stash' && flag === 'list' ? 'stash@{0}\tWIP on main: 1a2b3c old idea\n'
      : cmd === 'diff' && flag === '--stat' ? ' src/login.ts | 4 ++--\n'
      : cmd === 'diff' ? '@@ -1 +1 @@\n-retry()\n+retryTwice()\n'
      : cmd === 'push' ? 'To github.com:o/r.git\n * [new branch] main -> main'
      : ''
    return { value: { exitCode: 0, stdout: out, stderr: '' } } as never
  })
  const ran = () => runs.filter(r => !['branch', 'stash list', 'diff', 'remote'].some(c => r.argv.join(' ').startsWith(c))).map(r => r.argv.join(' '))
  let asked = ''
  on('model.complete', ($, e) => {
    asked = e.prompt
    return { value: { isAnswered: true, text: '```\nfix(login): retry twice\n\n- the second try covers a slow token\n```', usage: {} } } as never
  })
  const raise = $ as unknown as { turn: { start: (input: object) => Promise<unknown> }; tool: { call: (input: object) => Promise<unknown> } }
  await raise.turn.start({ text: 'make login retry', turnId: 't1' })
  await raise.tool.call({ tool: 'Edit', file_path: '/w/src/login.ts', old_string: 'a', new_string: 'b' })

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'git-toggle' }) // the header's counts open the Git tab
  expect(await ui.find({ type: 'Button', key: 'tab-git' })).toMatchObject({ props: { label: 'Git (2)', variant: 'primary' } })
  expect((await ui.find({ type: 'Box', key: 'git-head' }))?.text).toMatch(/⎇ main.*no upstream/s)
  expect((await ui.find({ type: 'Box', key: 'git-branches' }))?.text).toMatch(/● main.*current.*○ feature/s)
  expect((await ui.find({ type: 'Box', key: 'git-stashes' }))?.text).toMatch(/stash@\{0\}.*WIP on main: 1a2b3c old idea/s)

  // nothing staged, nothing written: the first press drafts from every change (new files too), the box holds it
  expect(await ui.find({ type: 'Button', key: 'git-commit' })).toMatchObject({ props: { label: '✎ Draft, then commit' } })
  await ui.press({ key: 'git-commit' })
  expect(asked).toContain('The latest request: make login retry')
  expect(asked).toContain('git diff --stat HEAD:\n src/login.ts | 4 ++--')
  expect(asked).toContain('New, untracked files:\nsrc/retry.ts')
  const msg = 'fix(login): retry twice\n\n- the second try covers a slow token'
  expect((await ui.find({ type: 'Input', key: 'commit-msg' }))?.props.value).toBe(msg) // the fence dropped
  expect(ran()).toEqual([]) // nothing committed yet
  await ui.input({ key: 'commit-msg', text: 'fix(login): retry twice', kind: 'change' }) // edited by hand
  expect(await ui.find({ type: 'Button', key: 'git-commit' })).toMatchObject({ props: { label: '✓ Commit all' } })
  await ui.press({ key: 'git-commit' })
  expect(ran()).toEqual(['add -A', 'commit -F -'])
  expect(runs.find(r => r.argv[0] === 'commit')?.stdin).toBe('fix(login): retry twice')
  expect((await ui.find({ type: 'Input', key: 'commit-msg' }))?.props.value).toBe('') // cleared once committed

  // one file staged: the draft reads the staged diff only, ✓ Commit takes just that
  runs.length = 0
  status = '## main...origin/main [ahead 1]\nM  src/login.ts\n?? src/retry.ts\n'
  await ui.press({ key: 'git-add-src/retry.ts' })
  await ui.press({ key: 'git-unstage-src/login.ts' })
  await ui.press({ key: 'commit-draft' })
  expect(runs.filter(r => r.argv[0] === 'diff').map(r => r.argv.join(' '))).toEqual(['diff --stat --cached', 'diff --cached'])
  expect(asked).not.toContain('New, untracked files')
  await ui.press({ key: 'git-commit' })
  expect(ran()).toEqual(['add -A -- src/retry.ts', 'reset -q -- src/login.ts', 'commit -F -'])

  // with an upstream, Push is a plain push; what git printed shows above the cards
  runs.length = 0
  await ui.press({ key: 'git-push' })
  expect(ran()).toEqual(['push'])
  expect((await ui.find({ type: 'Box', key: 'git-output' }))?.text).toMatch(/✓ git push.*\[new branch\] main -> main/s)

  // a destructive action takes two presses
  status = '## main...origin/main\n M src/login.ts\n'
  await ui.press({ key: 'git-tab-refresh' })
  runs.length = 0
  await ui.press({ key: 'git-discard-src/login.ts' })
  expect(ran()).toEqual([])
  expect((await ui.find({ type: 'Box', key: 'git-changes' }))?.text).toContain('↺ discard: press again')
  await ui.press({ key: 'git-discard-src/login.ts' })
  expect(ran()).toEqual(['restore -- src/login.ts'])

  runs.length = 0
  await ui.press({ key: 'git-stash' })
  await ui.press({ key: 'git-pop-stash@{0}' })
  await ui.press({ key: 'git-switch-feature' })
  await ui.press({ key: 'git-merge-feature' })
  await ui.input({ key: 'git-new-branch', text: ' fix/retry ' })
  await ui.press({ key: 'git-undo-commit' })
  await ui.press({ key: 'git-undo-commit' })
  expect(ran()).toEqual(['stash push -u', 'stash pop stash@{0}', 'switch feature', 'merge --no-edit feature', 'switch -c fix/retry', 'reset --soft HEAD~1'])

  expect(cleanCommit('Here is the commit message:\n\nfeat: x')).toBe('feat: x')
  expect(commitPrompt({ summary: '', prompt: '', stat: '', diff: '', untracked: [] })).toBe('The diff (may be cut):\n(none)')
  expect(stashesOf('stash@{0}\tWIP on main: x\nstash@{1}\tOn dev: y\n')).toEqual([
    { ref: 'stash@{0}', text: 'WIP on main: x' },
    { ref: 'stash@{1}', text: 'On dev: y' },
  ])
  await ui.unmount()
  const cli = await $.ui.mount({ plugin: 'status-panel', surface: 'terminal', ...PANE }) // the tab stays open, and draws in the terminal
  expect((await cli.find({ type: 'Box', key: 'git-head' }))?.text).toMatch(/⎇ main/)
  await cli.unmount()
})

test('outside a repo the Git tab inits one, or clones one into an empty folder', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  let entries = [{ name: '.DS_Store', kind: 'file', size: 6, mtimeMs: 0, isLink: false }]
  on('fs.list', () => ({ value: entries }) as never)
  const removed: string[] = []
  on('fs.remove', ($, e) => (removed.push(e.path), { value: undefined }) as never)
  let isRepo = false
  const runs: string[] = []
  on('process.run', ($, e) => {
    if (e.argv[1] === 'status') return { value: isRepo ? { exitCode: 0, stdout: '## main\n', stderr: '' } : { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } } as never
    if (['clone', 'init'].includes(e.argv[1] ?? '') || e.argv[2] === 'add') runs.push(e.argv.slice(1).join(' '))
    return { value: { exitCode: 0, stdout: '', stderr: e.argv[1] === 'clone' ? "Cloning into '.'..." : '' } } as never
  })
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-git' })
  expect(await ui.find({ type: 'Text', text: /This folder is not a git repository/ })).toBeDefined()
  await ui.input({ key: 'git-clone', text: ' git@github.com:o/r.git ' })
  expect(removed).toEqual(['/w/.DS_Store']) // or git would call the folder not empty
  expect(runs).toEqual(['clone -- git@github.com:o/r.git .'])
  expect((await ui.find({ type: 'Box', key: 'git-output' }))?.text).toMatch(/✓ git clone.*Cloning into/s)

  entries = [...entries, { name: 'notes.md', kind: 'file', size: 9, mtimeMs: 0, isLink: false }]
  await ui.press({ key: 'git-output-close' })
  expect(await ui.find({ type: 'Input', key: 'git-clone' })).toBeUndefined() // a folder with files gets no clone
  isRepo = true
  await ui.press({ key: 'git-init' })
  expect(runs.at(-1)).toBe('init')
  expect((await ui.find({ type: 'Box', key: 'git-head' }))?.text).toMatch(/⎇ main/)
  // a new repo has no remote: name one, so Push and Pull have somewhere to go
  await ui.input({ key: 'git-remote', text: 'git@github.com:o/r.git' })
  expect(runs.at(-1)).toBe('remote add -- origin git@github.com:o/r.git')
  await ui.unmount()
})

test('Snippets saves what the prompt box holds, per folder, and puts a saved one back in the box', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/w' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  const store = new Map<string, unknown>([['snippets:/other', ['not this folder']]])
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => (store.set(e.key, e.value), { value: undefined }))
  let box = ''
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  const filled: string[] = []
  on('prompt.fill', ($, e) => {
    filled.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length } as never
  })
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'tab-history' }) // snippets share the tab with History
  expect(await ui.find({ type: 'Text', text: /0 saved for this folder/ })).toBeDefined()
  await ui.press({ key: 'snippet-save' })
  expect(toasts.at(-1)).toMatch(/Type the prompt in the prompt box first/)

  box = '  run the tests and fix what fails\nthen summarize  '
  await ui.press({ key: 'snippet-save' })
  box = 'review the diff'
  await ui.press({ key: 'snippet-save' })
  expect(store.get('snippets:/w')).toEqual(['review the diff', 'run the tests and fix what fails\nthen summarize']) // newest first, trimmed
  expect(await ui.find({ type: 'Text', text: '+1 line' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'tab-snippets' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'HISTORY' })).toBeDefined() // the earlier sessions follow the snippets

  await ui.press({ key: 'snippet-use-1' })
  expect(filled).toEqual(['run the tests and fix what fails\nthen summarize'])
  await ui.press({ key: 'snippet-del-0' })
  expect(store.get('snippets:/w')).toEqual(['run the tests and fix what fails\nthen summarize'])
  expect(store.get('snippets:/other')).toEqual(['not this folder'])
  await ui.unmount()
})

test('Compact folds the header into one line and stays folded', async ($, on) => {
  mock.clock(on)
  on('session.cwd', () => ({ value: '/home/u/app' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  on('fs.read', () => ({ deny: 'ENOENT' }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('tool.call', () => ({ result: {}, text: 'ok' }))
  on('process.run', ($, e) =>
    e.argv[0] === 'git' ? ({ value: { exitCode: 0, stdout: '## dev\n M a.ts\n', stderr: '' } } as never) : ({ deny: 'no' } as never),
  )
  const store = new Map<string, unknown>()
  on('store.get', ($, e) => ({ value: store.get(e.key) }))
  on('store.set', ($, e) => (store.set(e.key, e.value), { value: undefined }))
  const raise = $ as unknown as { session: { measure: (input: object) => Promise<unknown> }; tool: { call: (input: object) => Promise<unknown> } }
  await raise.session.measure({
    context: { tokens: 90_000, window: 200_000, percent: 45 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 12 }, { kind: 'seven_day', percentUsed: 64 }],
    changed: ['context', 'rateLimits'],
  })
  await raise.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'status-panel', surface, ...PANE })
    if (surface === 'terminal') await ui.press({ key: 'header-compact' })
    expect(await ui.find({ type: 'Box', key: 'account' })).toBeUndefined()
    expect(await ui.find({ type: 'Box', key: 'cwd' })).toBeUndefined()
    expect((await ui.find({ type: 'Box', key: 'compact' }))?.text).toMatch(/✻.*idle.*45% context.*· app.*⎇ dev · 1 changed.*Weekly 64%.*▾ Expand/s)
    expect(await ui.find({ type: 'Button', key: 'tab-summary' })).toBeDefined() // the tabs stay
    await ui.unmount()
  }
  expect(store.get('compactHeader')).toBe(true)
  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  await ui.press({ key: 'header-expand' })
  expect(await ui.find({ type: 'Box', key: 'cwd' })).toBeDefined()
  expect(store.get('compactHeader')).toBe(false)
  await ui.unmount()
})

test('the Agents tab follows each subagent and background command from start to finish', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.cwd', () => ({ value: '/p' }))
  on('session.model', () => ({ value: 'claude-test' }))
  on('session.turns', () => ({ value: 1 }))
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-haiku', agentId: `a${++n}` }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('tool.call', ($, e) =>
    (e.tool === 'Bash'
      ? { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' }, text: 'Command running in background with ID: b1' }
      : { result: {}, text: 'ok' }) as never,
  )
  on('agent.list', () => ({
    value: [
      { id: 'a1', description: 'Find auth code', type: 'Explore', status: 'running', kind: 'local_agent', taskStatus: 'running', label: 'Reading src/auth/*.ts', startTime: 1_000_000, cwd: '/p', tokenCount: 34_000, tokenSamples: [], model: 'claude-haiku' },
    ],
  }) as never)
  const raise = $ as unknown as {
    agent: { spawn: (input: object) => Promise<unknown> }
    turn: { start: (input: object) => Promise<unknown>; complete: (input: object) => Promise<unknown> }
    tool: { call: (input: object) => Promise<unknown> }
    prompt: { submit: (input: object) => Promise<unknown> }
  }
  const spawn = (description: string, subagentType: string, background: boolean) =>
    raise.agent.spawn({ tool_use_id: description, prompt: 'p', description, subagentType, provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm', background, fork: false })
  await raise.turn.start({ text: 'look around', turnId: 't1' })
  await spawn('Find auth code', 'Explore', true)
  await spawn('Review diff', 'general-purpose', false)
  await raise.tool.call({ tool: 'Bash', command: 'npm run dev', description: 'Start the dev server', run_in_background: true })
  await clock.advance(90_000)
  await raise.turn.complete({ answer: 'looks fine', durationMs: 0, isAborted: false, turnId: 'r', reason: 'answer', agentId: 'a2' })

  const ui = await $.ui.mount({ plugin: 'status-panel', surface: 'desktop', ...PANE })
  expect(await ui.find({ type: 'Button', key: 'tab-agents' })).toMatchObject({ props: { label: 'Agents (2)' } })
  await ui.press({ key: 'tab-agents' }) // reads the engine's list: a1's progress and tokens
  expect(await ui.find({ type: 'Text', text: /2 running · 1 finished/ })).toBeDefined()
  const card = async (id: string) => (await ui.find({ type: 'Box', key: `task-${id}-card` }))?.text ?? ''
  expect(await card('a1')).toMatch(/Find auth code.*● RUNNING.*Explore · background · 1m 30s · 34k tokens · claude-haiku.*Reading src\/auth\/\*\.ts/s)
  expect(await card('a2')).toMatch(/Review diff.*✓ DONE.*general-purpose · 1m 30s/s)
  expect(await card('b1')).toMatch(/Start the dev server.*● RUNNING.*shell/s)
  await ui.press({ key: 'task-b1' })
  expect((await ui.find({ type: 'Code' }))?.props.source).toBe('npm run dev')

  // the command's notification ends it; the turn that notification starts is no prompt of the person's
  const note = '<task-notification>\n<task-id>b1</task-id>\n<status>killed</status>\n<summary>Background command "Start the dev server" was stopped</summary>\n</task-notification>'
  await raise.turn.complete({ answer: '', durationMs: 0, isAborted: false, turnId: 't1', reason: 'answer' })
  await raise.prompt.submit({ text: note, origin: { kind: 'task-notification' }, wait: false })
  await raise.turn.start({ text: note, turnId: 't2' })
  expect(await card('b1')).toMatch(/■ STOPPED.*was stopped/s)
  await ui.press({ key: 'tab-activity' })
  expect(await ui.find({ type: 'Text', text: /💬 Prompt 2/ })).toBeUndefined()

  expect(taskNotificationOf(note)).toEqual({ id: 'b1', status: 'killed', summary: 'Background command "Start the dev server" was stopped' })
  expect(taskNotificationOf('no notification here')).toBeUndefined()
  await ui.unmount()
})
