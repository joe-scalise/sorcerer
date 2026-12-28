const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_REPO = 'joe-scalise/sorcerer'
const DEFAULT_HOMEPAGE = 'https://sorcerer.sh'
const DEFAULT_LICENSE = 'Apache-2.0'
const DEFAULT_OUTPUT = path.join('bucket', 'sorcerer.json')

function normalizeVersion(tagOrVersion) {
  if (typeof tagOrVersion !== 'string') {
    throw new Error('Version must be a string')
  }
  const trimmed = tagOrVersion.trim()
  const version = trimmed.startsWith('v') ? trimmed.slice(1) : trimmed
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Invalid stable version: ${tagOrVersion} (expected MAJOR.MINOR.PATCH or vMAJOR.MINOR.PATCH)`)
  }
  return version
}

function getWindowsInstallerName(version) {
  return `Sorcerer-${normalizeVersion(version)}-win-x64.exe`
}

function parseSha256Sums(text, targetFile) {
  if (typeof text !== 'string') {
    throw new Error('SHA256SUMS content must be a string')
  }
  const sums = new Map()
  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    const match = line.match(/^([a-fA-F0-9]{64})[ \t]+\*?(.+)$/)
    if (!match) {
      throw new Error(`Invalid SHA256SUMS line: ${line}`)
    }
    sums.set(match[2].trim(), match[1].toLowerCase())
  }
  if (targetFile !== undefined) {
    const hash = sums.get(targetFile)
    if (!hash) {
      throw new Error(`Installer checksum not found in SHA256SUMS.txt: ${targetFile}`)
    }
    return hash
  }
  return sums
}

function readPackageMetadata(root = process.cwd()) {
  const pkgPath = path.join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  return {
    description: pkg.description || 'Multi-session desktop workbench for orchestrating AI coding agents in isolated Git worktrees.',
    homepage: pkg.homepage || DEFAULT_HOMEPAGE,
    license: pkg.license || DEFAULT_LICENSE
  }
}

function buildScoopManifest({ version, sha256, description, homepage, license, repo }) {
  const normalizedVersion = normalizeVersion(version)
  if (typeof sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(sha256.trim())) {
    throw new Error(`Invalid SHA256 hash: ${sha256}`)
  }
  const resolvedRepo = repo || DEFAULT_REPO
  const resolvedHomepage = homepage || DEFAULT_HOMEPAGE
  const resolvedLicense = license || DEFAULT_LICENSE
  const resolvedDescription = description || 'Multi-session desktop workbench for orchestrating AI coding agents in isolated Git worktrees.'
  const installer = getWindowsInstallerName(normalizedVersion)
  const lowerHash = sha256.trim().toLowerCase()

  return {
    version: normalizedVersion,
    description: resolvedDescription,
    homepage: resolvedHomepage,
    license: resolvedLicense,
    architecture: {
      '64bit': {
        url: `https://github.com/${resolvedRepo}/releases/download/v${normalizedVersion}/${installer}#/dl.7z`,
        hash: lowerHash
      }
    },
    pre_install: [
      'Expand-7zipArchive "$dir\\`$PLUGINSDIR\\app-64.7z" "$dir"',
      'Remove-Item "$dir\\`$*", "$dir\\Uninstall*" -Force -Recurse -ErrorAction SilentlyContinue'
    ],
    bin: 'Sorcerer.exe',
    shortcuts: [
      [
        'Sorcerer.exe',
        'Sorcerer'
      ]
    ],
    checkver: {
      github: `https://github.com/${resolvedRepo}`
    },
    autoupdate: {
      architecture: {
        '64bit': {
          url: `https://github.com/${resolvedRepo}/releases/download/v$version/Sorcerer-$version-win-x64.exe#/dl.7z`,
          hash: {
            url: '$baseurl/SHA256SUMS.txt',
            regex: '(?m)^$sha256\\s+Sorcerer-$version-win-x64\\.exe\\r?$'
          }
        }
      }
    }
  }
}

function updateScoopManifest({ tagOrVersion, sumsPath, outputPath = DEFAULT_OUTPUT, root = process.cwd(), repo = DEFAULT_REPO }) {
  const version = normalizeVersion(tagOrVersion)
  const installer = getWindowsInstallerName(version)
  const sumsText = fs.readFileSync(sumsPath, 'utf8')
  const sha256 = parseSha256Sums(sumsText, installer)
  const metadata = readPackageMetadata(root)
  const manifest = buildScoopManifest({
    version,
    sha256,
    description: metadata.description,
    homepage: metadata.homepage,
    license: metadata.license,
    repo
  })
  fs.mkdirSync(path.dirname(outputPath), { recursive: true })
  fs.writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  return { version, installer, sha256, outputPath }
}

if (require.main === module) {
  const [, , tagOrVersion, sumsPath, outputPath] = process.argv
  if (!tagOrVersion || !sumsPath) {
    console.error('Usage: node scripts/update-scoop-manifest.cjs <tag-or-version> <path-to-SHA256SUMS.txt> [output-path]')
    process.exit(1)
  }
  try {
    const repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO
    const result = updateScoopManifest({
      tagOrVersion,
      sumsPath,
      outputPath: outputPath || DEFAULT_OUTPUT,
      repo
    })
    console.log(`Updated Scoop manifest: ${result.outputPath} (v${result.version}, ${result.sha256})`)
  } catch (error) {
    console.error(`Failed to update Scoop manifest: ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = {
  DEFAULT_REPO,
  normalizeVersion,
  getWindowsInstallerName,
  parseSha256Sums,
  buildScoopManifest,
  readPackageMetadata,
  updateScoopManifest
}
