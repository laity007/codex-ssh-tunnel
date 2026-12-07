import { cp, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const path = (...components) => join(repo, ...components)
const plugin = 'codex-ssh-tunnel'
const source = path('plugins', plugin)
const manifest = JSON.parse(await readFile(join(source, '.codex-plugin', 'plugin.json'), 'utf8'))
const lockfile = JSON.parse(await readFile(path('package-lock.json'), 'utf8'))
if (manifest.version !== lockfile.version) throw new Error('Plugin and package-lock versions disagree')
const optional = Object.entries(lockfile.packages)
  .filter(([location, specification]) => location.startsWith('node_modules/') && specification.optional)
  .map(([location]) => location)
const parent = process.argv[2] ? resolve(process.argv[2]) : path('dist')
await mkdir(parent, { recursive: true })
const destination = await mkdtemp(join(parent, `marketplace-${manifest.version}-`))
const pluginDestination = join(destination, 'plugins', plugin)
await mkdir(join(destination, '.agents', 'plugins'), { recursive: true })
await cp(path('.agents', 'plugins', 'marketplace.json'), join(destination, '.agents', 'plugins', 'marketplace.json'))
await cp(source, pluginDestination, { recursive: true })
if (process.platform === 'win32') {
  const mcpPath = join(pluginDestination, '.mcp.json')
  const mcp = JSON.parse(await readFile(mcpPath, 'utf8'))
  const server = mcp.mcpServers.codex_ssh_tunnel
  server.command = 'cmd.exe'
  server.args = ['/d', '/c', '.\\manager\\Start-Mcp.cmd']
  await writeFile(mcpPath, JSON.stringify(mcp, null, 2) + '\n')
}
await cp(path('node_modules'), join(pluginDestination, 'node_modules'), {
  recursive: true,
  filter: (file) => {
    const location = relative(repo, file).replaceAll('\\', '/')
    return !file.endsWith('.map') && !file.endsWith('.package-lock.json') &&
      !/(^|\/)(?:test|tests|fixtures|examples|benchmarks|\.github)(?:\/|$)/i.test(location) &&
      !optional.some((dependency) => location === dependency || location.startsWith(dependency + '/'))
  },
})
for (const script of ['Install-Windows.ps1', 'Uninstall-Windows.ps1', 'Open-Manager.ps1']) {
  await cp(path('scripts', script), join(destination, script))
}
for (const name of ['LICENSE', 'UPSTREAM-NOTICE']) await cp(path(name), join(destination, name))
await cp(path('docs', 'windows-user-guide.md'), join(destination, 'README.md'))
const dependencies = []
for (const [location, specification] of Object.entries(lockfile.packages)) {
  if (!location.startsWith('node_modules/') || specification.optional) continue
  const installed = join(pluginDestination, location)
  const metadata = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
  const license = metadata.license ?? (metadata.name === 'ssh2' ? 'MIT' : undefined)
  if (metadata.version !== specification.version || typeof license !== 'string') {
    throw new Error('Runtime dependency differs from the lockfile or lacks a license: ' + location)
  }
  const notices = (await readdir(installed)).filter((file) => /^(license|licence|copying|notice)(\.|$)/i.test(file))
  if (!notices.length) throw new Error('Runtime license file is missing: ' + location)
  dependencies.push({ name: metadata.name, version: metadata.version, license,
    notices: notices.map((file) => 'plugins/' + plugin + '/' + location + '/' + file) })
}
await writeFile(join(destination, 'dependencies.json'), JSON.stringify({
  pluginVersion: manifest.version, node: lockfile.packages[''].engines.node, dependencies,
  omittedOptionalPackages: optional,
}, null, 2) + '\n')
console.log(destination)
