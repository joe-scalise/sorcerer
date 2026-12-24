import { execFile } from 'child_process'
import type { ProviderRunner } from './provider-runners'

export function probeProviderBinary(binaryPath: string, runner: ProviderRunner, signal?: AbortSignal): Promise<{
  detected: boolean
  help?: string
  error?: string
  supportsModelFlag: boolean
}> {
  const args = runner.probeArgs?.() || ['--help']
  const useShell = /\.(cmd|bat)$/i.test(binaryPath)
  // Node delegates npm command shims to cmd.exe. Quote their absolute path
  // because user profile directories can contain spaces.
  const command = useShell ? `"${binaryPath}"` : binaryPath
  return new Promise(resolve => {
    const child = execFile(command, args, {
      // Always suppress update checks during background provider probes.
      env: { ...process.env, ...runner.getEnv('provider-probe', { skipUpdateChecks: true }) },
      encoding: 'utf8',
      timeout: 4000,
      signal,
      windowsHide: true,
      shell: useShell
    }, (error, stdout, stderr) => {
      const output = `${stdout || ''}\n${stderr || ''}`.trim()
      const supportsModelFlag = /(^|\s)(-m,\s*)?--model\b/m.test(output)
      if (!error) runner.observeHelp?.(output)
      if (!error || (!error.killed && typeof error.code === 'number' && /usage:/i.test(output))) {
        resolve({ detected: true, supportsModelFlag, help: output })
      } else {
        resolve({ detected: false, error: output.split('\n')[0] || error.message, supportsModelFlag })
      }
    })
    child.stdin?.end()
  })
}
