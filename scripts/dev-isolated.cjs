const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const override = process.env.SORCERER_DATA_DIR?.trim()
const dataDir = override ? path.resolve(override) : path.join(os.homedir(), '.sorcerer-dev')

console.log(`[dev:isolated] Using SORCERER_DATA_DIR=${dataDir}`)

const isWindows = process.platform === 'win32'
const command = isWindows ? 'npm.cmd' : 'npm'
const child = spawn(command, ['run', 'dev'], {
  env: { ...process.env, SORCERER_DATA_DIR: dataDir },
  stdio: 'inherit',
  shell: isWindows
})

child.on('error', (error) => {
  console.error('[dev:isolated] Failed to start dev server:', error)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 0)
})
