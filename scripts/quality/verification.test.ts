import { describe, expect, it, vi } from 'vitest'
import {
  affectedProjectNames,
  loadWorkspaceProjects,
  topologicalProjects,
  parseArguments,
  collectChangedFiles,
  createVerificationPlan,
  executeVerificationPlan,
} from './verification.mjs'

describe('verification task graph', () => {
  const projects = loadWorkspaceProjects()

  it.each(['pr', 'full'])('runs the Replay suites under Bun in the root Node lane for %s', mode => {
    const plan = createVerificationPlan(parseArguments(['--mode', mode, '--phase', 'root-node']),
      { base: 'test', files: ['scripts/quality/replay-view.ts'] }, projects)
    expect(plan.tasks.find(task => task.command === 'bun')?.args)
      .toContain('scripts/quality/replay-view.test.ts')
  })

  it('discovers the terminal test workspace declared by the root manifest', () => {
    expect(projects.find(project => project.name === '@chardesk/terminal-canvas-demo')?.root)
      .toBe('examples/terminal-canvas')
  })

  it.each(['pr', 'full'])('runs TUI tests in the products lane for %s changes', mode => {
    for (const file of ['packages/terminal/src/surface.ts', 'packages/local-runtime/src/sessions.ts']) {
      const options = parseArguments(['--mode', mode, '--phase', 'workspace-tests', '--workspace-group', 'products'])
      const plan = createVerificationPlan(options, { base: 'test', files: [file] }, projects)
      expect(plan.tasks.some(task => task.label === 'test @chardesk/terminal-canvas-demo')).toBe(true)
      expect(plan.tasks.some(task => task.label === 'test:pty @chardesk/terminal-canvas-demo')).toBe(true)
      expect(plan.tasks.some(task => task.label === 'test @chardesk/cli')).toBe(true)
    }
  })

  it('keeps the built PTY gate explicit in quick mode', () => {
    const plan = createVerificationPlan(parseArguments(['--mode', 'quick', '--phase', 'workspace-tests']),
      { base: 'test', files: ['packages/terminal/src/surface.ts'] }, projects)
    expect(plan.tasks.some(task => task.label === 'test @chardesk/terminal-canvas-demo')).toBe(true)
    expect(plan.tasks.some(task => task.label === 'test:pty @chardesk/terminal-canvas-demo')).toBe(false)
  })

  it.each(['pr', 'full'])('runs local runtime tests in the products lane for %s changes', mode => {
    for (const file of ['packages/local-runtime/src/capabilities.ts', 'packages/editor-core/src/writeText.ts']) {
      const options = parseArguments(['--mode', mode, '--phase', 'workspace-tests', '--workspace-group', 'products'])
      const plan = createVerificationPlan(options, { base: 'test', files: [file] }, projects)
      expect(plan.tasks.some(task => task.label === 'test @chardesk/local-runtime')).toBe(true)
    }
  })

  it('covers every workspace test suite across the CI groups', () => {
    const options = ['--mode', 'full', '--phase', 'workspace-tests']
    const changes = { base: 'test', files: [] }
    const testLabels = (plan: ReturnType<typeof createVerificationPlan>) => plan.tasks
      .filter(task => task.label.startsWith('test ')).map(task => task.label)
    const all = testLabels(createVerificationPlan(parseArguments(options), changes, projects))
    const grouped = new Set(['core', 'products', 'services', 'sites'].flatMap(group =>
      testLabels(createVerificationPlan(parseArguments([...options, '--workspace-group', group]), changes, projects))))
    expect([...grouped].sort()).toEqual(all.sort())
  })

  it('typechecks the TUI and treats runtime version changes as a global input', () => {
    const plan = createVerificationPlan(parseArguments(['--mode', 'pr', '--phase', 'typecheck']),
      { base: 'test', files: ['packages/terminal/src/surface.ts'] }, projects)
    expect(plan.tasks.some(task => task.label === 'typecheck @chardesk/terminal-canvas-demo')).toBe(true)
    expect(affectedProjectNames(projects, ['.bun-version']).size).toBe(projects.length + 1)
  })

  it('orders workspace dependencies before their consumers', () => {
    const order = topologicalProjects(projects, ['@chardesk/cli']).map(project => project.name)
    expect(order.indexOf('@chardesk/protocol')).toBeLessThan(order.indexOf('@chardesk/chargraph'))
    expect(order.indexOf('@chardesk/chargraph')).toBeLessThan(order.indexOf('@chardesk/cli'))
    expect(order.at(-1)).toBe('@chardesk/cli')
    expect(new Set(order).size).toBe(order.length)
  })

  it('orders application package dependencies before the application', () => {
    const order = topologicalProjects(projects, ['@chardesk/sync-server'])
      .map(project => project.name)
    expect(order).toEqual([
      '@chardesk/collaboration-protocol',
      '@chardesk/sync-server',
    ])
  })

  it('includes transitive workspace consumers for a package change', () => {
    const affected = affectedProjectNames(projects, ['packages/protocol/src/index.ts'])
    expect(affected.has('@chardesk/protocol')).toBe(true)
    expect(affected.has('@chardesk/chargraph')).toBe(true)
    expect(affected.has('@chardesk/cli')).toBe(true)
    expect(affected.has('root')).toBe(true)
  })

  it('keeps documentation-only changes scoped to the docs app', () => {
    expect([...affectedProjectNames(projects, ['apps/docs/content/docs/index.mdx'])])
      .toEqual(['@chardesk/docs'])
  })

  it('falls back to the complete graph for global tool inputs', () => {
    const affected = affectedProjectNames(projects, ['package-lock.json'])
    expect(affected.size).toBe(projects.length + 1)
  })

  it('treats every workflow definition as a global input', () => {
    const affected = affectedProjectNames(projects, ['.github/workflows/release.yml'])
    expect(affected.size).toBe(projects.length + 1)
  })

  const planFor = (files: string[], mode = 'quick', phase = 'all') => createVerificationPlan(
    parseArguments(['--mode', mode, '--phase', phase]), { base: 'test', files }, projects,
  )

  it('normalizes explicit files without widening their scope', () => {
    const options = parseArguments(['--file', './packages/cell-ui/src/checkbox.ts', '--file', 'packages/cell-ui/src/checkbox.ts', '--dry-run'])
    expect(options.files).toEqual(['packages/cell-ui/src/checkbox.ts'])
    expect(options.dryRun).toBe(true)
    const selected = planFor(options.files).selected
    expect(selected).toContain('@chardesk/cell-ui')
    expect(selected).toContain('@chardesk/cell-ui-site')
    expect(selected).toContain('@chardesk/site')
  })

  it.each(['pr', 'full'])('rejects narrowed %s gates', mode => {
    expect(() => parseArguments(['--mode', mode, '--file', 'apps/canvas/src/app/App.tsx'])).toThrow('only allowed in quick')
  })

  it.each([
    ['--file'], ['--file', '../outside.ts'], ['--file', 'packages/cell-ui'],
    ['--phase', 'typo'], ['--mode', 'typo'], ['--mode', '--dry-run'],
    ['--phase', 'cell-e2e', '--cell-project', 'firefox'], ['--phase', 'quality', '--cell-project', 'chromium'],
  ])('rejects invalid arguments: %j', (...args) => {
    expect(() => parseArguments(args)).toThrow()
  })

  it('collects removed paths and both sides of renames with NUL-safe git output', () => {
    const readGit = vi.fn((args: string[]) => {
      if (args.includes('base...HEAD')) return 'packages/cell-ui/src/removed.ts\0'
      if (args[0] === 'ls-files') return 'apps/cell-ui/src/new file.tsx\0'
      return 'apps/cell-ui/src/old.tsx\0apps/cell-ui/src/renamed.tsx\0'
    })
    expect(collectChangedFiles('base', readGit).files).toEqual([
      'apps/cell-ui/src/new file.tsx', 'apps/cell-ui/src/old.tsx', 'apps/cell-ui/src/renamed.tsx', 'packages/cell-ui/src/removed.ts',
    ])
    for (const [args] of readGit.mock.calls.filter(([args]) => args[0] === 'diff')) {
      expect(args).toContain('--no-renames')
      expect(args).not.toContain('--diff-filter=ACMR')
    }
  })

  it('keeps a leaf helper on deterministic tests without Cell browser builds', () => {
    const plan = planFor(['packages/cell-ui/src/checkbox.ts'])
    expect(plan.tasks.find(task => task.label === 'cell node tests')!.args)
      .toEqual(['run', 'test:node', '-w', '@chardesk/cell-ui', '--', 'src/checkbox.test.tsx', 'src/press.test.tsx'])
    expect(plan.tasks.find(task => task.label === 'test @chardesk/cell-ui-site')!.args)
      .toEqual(['run', 'test', '--workspace', '@chardesk/cell-ui-site', '--ignore-scripts'])
    expect(plan.tasks.some(task => task.label === 'Cell browser tests')).toBe(false)
    expect(plan.deferred).not.toEqual([])
  })

  it('routes Gallery CSS to Gallery tests and Chromium, without splitting local DOM', () => {
    const plan = planFor(['apps/cell-ui/src/styles.css'])
    expect(plan.selected).toContain('@chardesk/cell-ui-site')
    expect(plan.tasks.filter(task => task.label === 'test @chardesk/cell-ui-site')).toHaveLength(1)
    const browser = plan.tasks.find(task => task.label === 'Cell browser tests')!
    expect(browser.args).toContain('--project=chromium')
    expect(browser.args).not.toContain('--project=webkit')
    expect(plan.tasks.some(task => task.args.includes('--shard'))).toBe(false)
  })

  it('escalates shared focus and subsumes leaf tests into the package suite', () => {
    const plan = planFor(['packages/cell-ui/src/checkbox.ts', 'packages/cell-ui/src/interaction.ts'])
    expect(plan.cell.nodeTests).toEqual([])
    expect(plan.tasks.filter(task => task.label === 'test @chardesk/cell-ui')).toHaveLength(1)
    expect(plan.tasks.filter(task => task.label === 'Cell browser tests')).toHaveLength(1)
    expect(plan.tasks.find(task => task.label === 'Cell browser tests')!.args).toContain('--project=webkit')
    expect(new Set(plan.tasks.map(task => JSON.stringify([task.command, task.args]))).size).toBe(plan.tasks.length)
  })

  it.each(['packages/cell-ui/src/index.ts', 'packages/cell-ui/src/deleted.ts', 'apps/cell-ui/src/unclassified.tsx', 'apps/cell-ui/e2e/helpers/cell-probe.ts'])(
    'falls back safely for %s', file => {
      const plan = planFor([file])
      expect(plan.cell.fullPackage).toBe(true)
      expect(plan.cell.dualBrowser).toBe(true)
      expect(plan.cell.browser).toEqual([{ file: 'e2e', grep: null }])
    },
  )

  it('does not activate Cell E2E for unrelated application changes', () => {
    expect(planFor(['apps/canvas/src/app/App.tsx'], 'pr', 'cell-e2e').tasks).toEqual([])
  })

  it('splits complete Cell browser coverage by project without narrowing either lane', () => {
    for (const project of ['chromium', 'webkit']) {
      const options = parseArguments(['--mode', 'full', '--phase', 'cell-e2e', '--cell-project', project])
      const plan = createVerificationPlan(options, { base: 'test', files: ['packages/cell-ui/src/index.ts'] }, projects)
      const browserTask = plan.tasks.find(task => task.label === 'Cell browser tests')!
      expect(plan.tasks.some(task => task.label === 'build @chardesk/rendering')).toBe(true)
      expect(plan.tasks.some(task => task.label === 'build @chardesk/keyboard')).toBe(true)
      for (const dependency of ['@chardesk/rendering', '@chardesk/keyboard']) {
        expect(plan.tasks.indexOf(browserTask)).toBeGreaterThan(plan.tasks.findIndex(task => task.label === `build ${dependency}`))
      }
      expect(browserTask.args).toContain(`--project=${project}`)
      expect(browserTask.args).not.toContain(`--project=${project === 'chromium' ? 'webkit' : 'chromium'}`)
    }
  })

  it('skips the WebKit lane when a quick Cell plan requires only Chromium', () => {
    const changes = { base: 'test', files: ['apps/cell-ui/src/styles.css'] }
    const webkit = parseArguments(['--mode', 'quick', '--phase', 'cell-e2e', '--cell-project', 'webkit'])
    const chromium = parseArguments(['--mode', 'quick', '--phase', 'cell-e2e', '--cell-project', 'chromium'])
    expect(createVerificationPlan(webkit, changes, projects).tasks).toEqual([])
    const tasks = createVerificationPlan(chromium, changes, projects).tasks
    expect(tasks.filter(task => task.label === 'Cell browser tests')).toHaveLength(1)
    expect(tasks.some(task => task.label === 'build @chardesk/rendering')).toBe(true)
  })

  it('preserves an explicit app target even without changed files', () => {
    const options = parseArguments(['--target', 'app', '--phase', 'build'])
    const plan = createVerificationPlan(options, { base: 'test', files: [] }, projects)
    expect(plan.selected).toContain('@chardesk/canvas')
    expect(plan.tasks.some(task => task.args.includes('@chardesk/canvas'))).toBe(true)
  })

  it('keeps selected package DOM tests out of the node lane', () => {
    const plan = planFor(['packages/cell-ui/src/radio.dom.test.tsx'])
    expect(plan.cell.nodeTests).toEqual([])
    expect(plan.tasks.find(task => task.label === 'cell browser tests')!.args).toContain('src/radio.dom.test.tsx')
    expect(plan.cell.browser).toEqual([])
  })

  it('keeps deleted Canvas sources inside the Canvas workspace test lane', () => {
    const plan = planFor(['apps/canvas/src/deleted-file.ts', 'apps/canvas/src/app/App.tsx'], 'pr', 'workspace-tests')
    expect(plan.tasks.some(task => task.label === 'test @chardesk/canvas')).toBe(true)
  })

  it.each(['pr', 'full'])('retains complete quality/build gates in %s and adds Cell E2E', mode => {
    const plan = planFor(['packages/cell-ui/src/checkbox.ts'], mode)
    expect(plan.tasks.some(task => task.args.includes('knip'))).toBe(true)
    expect(plan.tasks.some(task => task.args.includes('check:architecture'))).toBe(true)
    expect(plan.tasks.some(task => task.label.startsWith('build '))).toBe(true)
    expect(plan.tasks.find(task => task.label === 'Cell browser tests')!.args).toContain('--project=webkit')
  })

  it('uses the identical task list for dry-run and execution and reports failed stages', () => {
    const plan = planFor(['packages/cell-ui/src/checkbox.ts'])
    const spawn = vi.fn(() => ({ status: 0 }))
    const log = vi.fn()
    expect(executeVerificationPlan(plan, { dryRun: true, spawn, log })).toBe(0)
    expect(spawn).not.toHaveBeenCalled()
    executeVerificationPlan(plan, { spawn, log })
    expect(spawn.mock.calls.map(call => call.slice(0, 2))).toEqual(plan.tasks.map(task => [task.command, task.args]))
    expect(log.mock.calls.some(([line]) => line.includes('timing:'))).toBe(true)
    spawn.mockReset().mockReturnValue({ status: 9 })
    expect(executeVerificationPlan(plan, { spawn, log })).toBe(9)
    expect(spawn).toHaveBeenCalledTimes(1)
  })
})
