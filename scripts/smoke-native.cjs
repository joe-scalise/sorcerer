// Exercise the shipped Electron ABI and SQLite WASM without opening a user profile.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createRequire } = require('node:module')

if (process.argv[2] !== '--child') {
  const packagedRoot = process.platform === 'darwin'
    ? `dist/${process.arch === 'arm64' ? 'mac-arm64' : 'mac'}/Sorcerer.app/Contents/Resources/app.asar`
    : `dist/${process.platform === 'win32' ? 'win' : 'linux'}-unpacked/resources/app.asar`
  const appRoot = path.resolve(process.argv[2] === '--packaged' ? packagedRoot : process.argv[2] || process.cwd())
  const result = spawnSync(require('electron'), [__filename, '--child', appRoot], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    stdio: 'inherit',
    timeout: 45000
  })
  if (result.error) console.error(result.error.message)
  process.exitCode = result.status ?? 1
} else {
  run().then(() => process.exit(0)).catch((error) => {
    console.error('Native smoke failed:', error)
    process.exit(1)
  })
}

async function run() {
  if (!process.versions.electron) throw new Error('Smoke test must run under Electron')
  const appRoot = path.resolve(process.argv[3])
  const appRequire = createRequire(path.join(appRoot, 'package.json'))
  if (appRoot.endsWith('.asar')) {
    for (const name of ['node-pty', 'sql.js', 'electron-updater']) {
      const resolved = appRequire.resolve(name)
      if (!resolved.startsWith(`${appRoot}${path.sep}`) && !resolved.startsWith(`${appRoot}.unpacked${path.sep}`)) {
        throw new Error(`Packaged dependency ${name} resolved outside the application: ${resolved}`)
      }
    }
  }
  const pkg = appRequire('./package.json')
  const pty = appRequire('node-pty')
  const initSqlJs = appRequire('sql.js')
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'sorcerer-native-smoke-'))
  try {
    const wasm = path.join(path.dirname(appRequire.resolve('sql.js')), 'sql-wasm.wasm')
    const SQL = await initSqlJs({ locateFile: () => wasm })
    const database = new SQL.Database()
    database.run('CREATE TABLE smoke (value TEXT)')
    database.run('INSERT INTO smoke VALUES (?)', ['persistent'])
    const databasePath = path.join(temporary, 'smoke.db')
    fs.writeFileSync(databasePath, database.export())
    database.close()
    const reopened = new SQL.Database(fs.readFileSync(databasePath))
    const value = reopened.exec('SELECT value FROM smoke')[0]?.values[0]?.[0]
    reopened.close()
    if (value !== 'persistent') throw new Error('SQLite persistence round trip failed')

    await checkTerminals(pty, temporary)
    console.log(`Native smoke passed: Sorcerer ${pkg.version}, Electron ${process.versions.electron}, ${process.platform}/${process.arch}; PTY input/resize/output/exit and SQLite WASM persistence`)
  } finally {
    // Only remove the exact temporary directory allocated by this invocation.
    const resolved = path.resolve(temporary)
    const parent = path.resolve(os.tmpdir())
    if (path.dirname(resolved) === parent && path.basename(resolved).startsWith('sorcerer-native-smoke-')) {
      fs.rmSync(resolved, { recursive: true, force: true })
    }
  }
}

async function checkTerminals(pty, cwd) {
  const windows = process.platform === 'win32'
  const count = windows ? 4 : 1
  const active = new Map()
  let timeout
  try {
    await new Promise((resolve, reject) => {
      let ready = 0
      timeout = setTimeout(() => reject(new Error(`PTY timeout after 15s (${ready}/${count} ready, ${active.size} active)`)), 15000)
      for (let i = 0; i < count; i++) {
        const marker = `SORCERER_PTY_OK_${i}`
        const code = windows ? 11 + i : 0
        const terminal = pty.spawn(windows ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh', windows ? ['/d', '/q'] : [], {
          name: 'xterm-256color', cols: 80, rows: 24, cwd, env: { ...process.env, SMOKE_MARKER: marker }
        })
        active.set(terminal, code)
        let output = ''
        let seen = false
        terminal.onExit(({ exitCode }) => {
          active.delete(terminal)
          if (ready !== count || exitCode !== code) {
            reject(new Error(`PTY ${i} exited with ${exitCode}, expected ${code} after all markers`))
          } else if (!active.size) resolve()
        })
        terminal.onData(data => {
          if (seen) return
          output += data
          if (!output.includes(marker)) return
          seen = true
          if (++ready !== count || active.size !== count) return
          // Exercise concurrent native exit callbacks. Write every exit in
          // one turn, only after all four Windows shells have produced output.
          try {
            for (const [shell, expected] of active) shell.write(windows ? `exit ${expected}\r\n` : 'exit\n')
          } catch (error) { reject(error) }
        })
        terminal.resize(100, 30)
        // Only the shell's expanded output contains its unique marker.
        terminal.write(windows ? 'echo %SMOKE_MARKER%\r\n' : 'printf "%s\\n" "$SMOKE_MARKER"\n')
      }
    })
  } finally {
    clearTimeout(timeout)
    await Promise.all(Array.from(active.keys(), shell => new Promise(resolve => {
      const deadline = setTimeout(resolve, 2000)
      shell.onExit(() => { clearTimeout(deadline); resolve() })
      try { shell.kill() } catch { /* May already be exiting. */ }
    })))
  }
}
