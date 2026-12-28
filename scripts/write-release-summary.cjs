const fs = require('node:fs')
const {
  DEFAULT_REPO,
  normalizeVersion,
  getWindowsInstallerName,
  parseSha256Sums
} = require('./update-scoop-manifest.cjs')

const WDSI_URL = 'https://www.microsoft.com/en-us/wdsi/filesubmission'

function formatReleaseSummary({ tag, version, winInstaller, winSha256, repo, scoopUpdated, wingetSubmitted }) {
  const normalizedVersion = normalizeVersion(version || tag)
  const resolvedTag = tag || `v${normalizedVersion}`
  const resolvedRepo = repo || DEFAULT_REPO
  const resolvedInstaller = winInstaller || getWindowsInstallerName(normalizedVersion)
  const resolvedSha256 = (winSha256 || '').trim().toLowerCase()
  const baseUrl = `https://github.com/${resolvedRepo}/releases/download/${resolvedTag}`
  const installerUrl = `${baseUrl}/${resolvedInstaller}`
  const checksumsUrl = `${baseUrl}/SHA256SUMS.txt`

  const scoopStatus = scoopUpdated === true || scoopUpdated === 'true'
    ? 'Updated `bucket/sorcerer.json` on `main`.'
    : scoopUpdated === 'unchanged' || scoopUpdated === false || scoopUpdated === 'false'
      ? 'No change needed (`bucket/sorcerer.json` already matches this release).'
      : 'Not run.'

  const wingetStatus = wingetSubmitted === true || wingetSubmitted === 'true'
    ? 'Submitted pull request to `microsoft/winget-pkgs` for `JoeScalise.Sorcerer`.'
    : wingetSubmitted === 'failed'
      ? 'Auto-PR failed. Check workflow logs or download the `winget-manifests-' + resolvedTag + '` artifact to submit manually.'
      : wingetSubmitted === 'skipped' || wingetSubmitted === false || wingetSubmitted === 'false'
        ? 'Skipped auto-PR (`WINGET_TOKEN` secret not set). Download the `winget-manifests-' + resolvedTag + '` artifact to submit manually.'
        : String(wingetSubmitted || 'Skipped.')

  return [
    `## Windows Distribution & SmartScreen Summary (${resolvedTag})`,
    '',
    '### Direct downloads',
    '',
    `- **Installer:** [${resolvedInstaller}](${installerUrl})`,
    `- **Checksums:** [SHA256SUMS.txt](${checksumsUrl})`,
    `- **SHA256:** \`${resolvedSha256}\``,
    '',
    '### Microsoft WDSI / SmartScreen submission checklist',
    '',
    `Submit the unsigned Windows installer manually at [Microsoft Security Intelligence File Submission](${WDSI_URL}):`,
    '',
    `1. Download \`${resolvedInstaller}\` from the link above and confirm its SHA256 matches \`${resolvedSha256}\`.`,
    `2. Open ${WDSI_URL}, choose **Software developer**, upload \`${resolvedInstaller}\`, and identify it as an open-source Electron desktop app built from \`https://github.com/${resolvedRepo}\`.`,
    '3. Select the incorrect detection / SmartScreen false-positive option if flagged, complete the browser verification step manually, and record the submission ID.',
    '',
    '### Scoop bucket status',
    '',
    `- **Status:** ${scoopStatus}`,
    '',
    '```powershell',
    `scoop bucket add sorcerer https://github.com/${resolvedRepo}`,
    'scoop install sorcerer/sorcerer',
    '```',
    '',
    '### WinGet status',
    '',
    `- **Manifest artifact:** \`winget-manifests-${resolvedTag}\``,
    `- **Auto-PR status:** ${wingetStatus}`,
    ''
  ].join('\n')
}

if (require.main === module) {
  try {
    const tagOrVersion = process.argv[2] || process.env.RELEASE_TAG
    const sumsPath = process.argv[3] || process.env.SHA256SUMS_PATH
    const repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO
    if (!tagOrVersion) {
      throw new Error('Missing release tag or version (pass as first arg or set RELEASE_TAG)')
    }
    const version = normalizeVersion(tagOrVersion)
    const tag = `v${version}`
    const winInstaller = getWindowsInstallerName(version)
    let winSha256 = process.env.WIN_SHA256 || ''
    if (!winSha256 && sumsPath) {
      winSha256 = parseSha256Sums(fs.readFileSync(sumsPath, 'utf8'), winInstaller)
    }
    if (!winSha256) {
      throw new Error('Missing Windows installer SHA256 (pass SHA256SUMS.txt path as second arg, set SHA256SUMS_PATH, or set WIN_SHA256)')
    }
    const summary = formatReleaseSummary({
      tag,
      version,
      winInstaller,
      winSha256,
      repo,
      scoopUpdated: process.env.SCOOP_UPDATED,
      wingetSubmitted: process.env.WINGET_SUBMITTED
    })
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`, 'utf8')
      console.log(`Wrote release summary for ${tag} to GITHUB_STEP_SUMMARY`)
    } else {
      process.stdout.write(summary)
    }
  } catch (error) {
    console.error(`Failed to write release summary: ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = {
  WDSI_URL,
  formatReleaseSummary
}
