import { expect, mock, test } from 'claude-code/testing'

import { accountLines, accountOf, describe, human, matches, mcpRows, patchToDiff, syncModeOf } from './format'
import { DEFAULT_MASCOT, mascot, mascotText } from './mascot'
import type { MascotAssets } from '../types'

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
    await ui.press({ key: 'tab-stats' })
    expect(await ui.find({ type: 'Button', key: 'stats-written' })).toBeDefined()
    for (const title of ['CHANGES', 'TOOLS', 'SESSION']) expect(await ui.find({ type: 'Text', text: title })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '+1' })).toBeDefined() // lines added
    expect(await ui.find({ type: 'Text', text: 'Most used' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'srv · list' })).toBeDefined() // a most-used tool, one row each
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
    await ui.press({ key: 'tab-stats' })
    expect(await ui.find({ type: 'Text', text: 'src/a.ts' })).toBeUndefined() // closed until pressed
    await ui.press({ key: 'stats-read' })
    const reads = await ui.findAll({ type: 'Text', text: /^(src\/a\.ts|b\.md)$/ })
    expect(reads.map(t => t.text)).toEqual(['src/a.ts', 'b.md']) // relative to the working directory, most read first
    expect(await ui.find({ type: 'Text', text: '×2' })).toBeDefined()
    await ui.press({ key: 'stats-written' })
    expect(await ui.find({ type: 'Text', text: 'x.ts' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '+2' })).toBeDefined()
    await ui.press({ key: 'stats-tools' })
    expect((await ui.findAll({ type: 'Text', text: 'Read' })).length).toBe(2) // its own list, beside Most used
    for (const k of ['stats-read', 'stats-written', 'stats-tools']) await ui.press({ key: k }) // closed again: shared by surfaces
    expect(await ui.find({ type: 'Text', text: 'src/a.ts' })).toBeUndefined()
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
