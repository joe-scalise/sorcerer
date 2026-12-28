const fs = require('node:fs')
const path = require('node:path')
const YAML = require('yaml')
const {
  DEFAULT_REPO,
  normalizeVersion,
  getWindowsInstallerName,
  parseSha256Sums,
  readPackageMetadata
} = require('./update-scoop-manifest.cjs')

const WINGET_SCHEMA_VERSION = '1.6.0'
const PACKAGE_IDENTIFIER = 'JoeScalise.Sorcerer'
const PUBLISHER = 'Joe Scalise'
const PACKAGE_NAME = 'Sorcerer'

function isValidIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = Date.parse(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === value
}

function resolveReleaseDate(version, root = process.cwd()) {
  const normalizedVersion = normalizeVersion(version)
  const notesPath = path.join(root, 'docs', 'releases', `v${normalizedVersion}.md`)
  if (fs.existsSync(notesPath)) {
    const notes = fs.readFileSync(notesPath, 'utf8').replace(/\r\n/g, '\n')
    const match = notes.match(/^Released: (\d{4}-\d{2}-\d{2})$/m)
    if (match && isValidIsoDate(match[1])) {
      return match[1]
    }
  }
  return new Date().toISOString().slice(0, 10)
}

function withSchemaHeader(schemaType, doc) {
  const header = `# yaml-language-server: $schema=https://aka.ms/winget-manifest.${schemaType}.${WINGET_SCHEMA_VERSION}.schema.json`
  const body = YAML.stringify(doc, { lineWidth: 0 })
  return `${header}\n${body}`
}

function generateWingetManifests({ version, sha256, releaseDate, description, homepage, license, repo }) {
  const normalizedVersion = normalizeVersion(version)
  if (typeof sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(sha256.trim())) {
    throw new Error(`Invalid SHA256 hash: ${sha256}`)
  }
  const resolvedRepo = repo || DEFAULT_REPO
  const resolvedHomepage = homepage || 'https://sorcerer.sh'
  const resolvedLicense = license || 'Apache-2.0'
  const resolvedDescription = description || 'Multi-session desktop workbench for orchestrating AI coding agents in isolated Git worktrees.'
  const resolvedDate = releaseDate && isValidIsoDate(releaseDate)
    ? releaseDate
    : new Date().toISOString().slice(0, 10)
  const installer = getWindowsInstallerName(normalizedVersion)
  const installerUrl = `https://github.com/${resolvedRepo}/releases/download/v${normalizedVersion}/${installer}`
  const releaseNotesUrl = `https://github.com/${resolvedRepo}/releases/tag/v${normalizedVersion}`
  const upperHash = sha256.trim().toUpperCase()

  const versionManifest = {
    PackageIdentifier: PACKAGE_IDENTIFIER,
    PackageVersion: normalizedVersion,
    DefaultLocale: 'en-US',
    ManifestType: 'version',
    ManifestVersion: WINGET_SCHEMA_VERSION
  }

  const installerManifest = {
    PackageIdentifier: PACKAGE_IDENTIFIER,
    PackageVersion: normalizedVersion,
    InstallerType: 'nullsoft',
    Scope: 'user',
    UpgradeBehavior: 'install',
    ReleaseDate: resolvedDate,
    Installers: [
      {
        Architecture: 'x64',
        InstallerUrl: installerUrl,
        InstallerSha256: upperHash
      }
    ],
    ManifestType: 'installer',
    ManifestVersion: WINGET_SCHEMA_VERSION
  }

  const localeManifest = {
    PackageIdentifier: PACKAGE_IDENTIFIER,
    PackageVersion: normalizedVersion,
    PackageLocale: 'en-US',
    Publisher: PUBLISHER,
    PublisherUrl: resolvedHomepage,
    PackageName: PACKAGE_NAME,
    PackageUrl: resolvedHomepage,
    License: resolvedLicense,
    LicenseUrl: `https://github.com/${resolvedRepo}/blob/main/LICENSE`,
    ShortDescription: resolvedDescription,
    ReleaseNotesUrl: releaseNotesUrl,
    ManifestType: 'defaultLocale',
    ManifestVersion: WINGET_SCHEMA_VERSION
  }

  return {
    [`${PACKAGE_IDENTIFIER}.yaml`]: withSchemaHeader('version', versionManifest),
    [`${PACKAGE_IDENTIFIER}.installer.yaml`]: withSchemaHeader('installer', installerManifest),
    [`${PACKAGE_IDENTIFIER}.locale.en-US.yaml`]: withSchemaHeader('defaultLocale', localeManifest)
  }
}

function writeWingetManifests({ tagOrVersion, sumsPath, outputDir, root = process.cwd(), repo = DEFAULT_REPO }) {
  const version = normalizeVersion(tagOrVersion)
  const installer = getWindowsInstallerName(version)
  const sumsText = fs.readFileSync(sumsPath, 'utf8')
  const sha256 = parseSha256Sums(sumsText, installer)
  const metadata = readPackageMetadata(root)
  const releaseDate = resolveReleaseDate(version, root)
  const manifests = generateWingetManifests({
    version,
    sha256,
    releaseDate,
    description: metadata.description,
    homepage: metadata.homepage,
    license: metadata.license,
    repo
  })
  fs.mkdirSync(outputDir, { recursive: true })
  const writtenFiles = []
  for (const [name, content] of Object.entries(manifests)) {
    const filePath = path.join(outputDir, name)
    fs.writeFileSync(filePath, content, 'utf8')
    writtenFiles.push(filePath)
  }
  return { version, installer, sha256, releaseDate, writtenFiles }
}

if (require.main === module) {
  const [, , tagOrVersion, sumsPath, outputDir] = process.argv
  if (!tagOrVersion || !sumsPath || !outputDir) {
    console.error('Usage: node scripts/generate-winget-manifests.cjs <tag-or-version> <path-to-SHA256SUMS.txt> <output-dir>')
    process.exit(1)
  }
  try {
    const repo = process.env.GITHUB_REPOSITORY || DEFAULT_REPO
    const result = writeWingetManifests({ tagOrVersion, sumsPath, outputDir, repo })
    console.log(`Generated ${result.writtenFiles.length} WinGet ${WINGET_SCHEMA_VERSION} manifests in ${outputDir} (v${result.version}, ${result.releaseDate})`)
  } catch (error) {
    console.error(`Failed to generate WinGet manifests: ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = {
  WINGET_SCHEMA_VERSION,
  PACKAGE_IDENTIFIER,
  resolveReleaseDate,
  generateWingetManifests,
  writeWingetManifests
}
