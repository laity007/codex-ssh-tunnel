import { cp, mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const path = (...components) => join(repo, ...components)
const plugin = 'codex-ssh-tunnel'
const source = path('plugins', plugin)
const manifest = JSON.parse(await readFile(join(source, '.codex-plugin', 'plugin.json'), 'utf8'))
const parent = process.argv[2] ? resolve(process.argv[2]) : path('dist')
await mkdir(parent, { recursive: true })
const destination = await mkdtemp(join(parent, `marketplace-${manifest.version}-`))
const pluginDestination = join(destination, 'plugins', plugin)
await mkdir(join(destination, '.agents', 'plugins'), { recursive: true })
await cp(path('.agents', 'plugins', 'marketplace.json'), join(destination, '.agents', 'plugins', 'marketplace.json'))
await cp(source, pluginDestination, { recursive: true })
await cp(path('node_modules'), join(pluginDestination, 'node_modules'), {
  recursive: true,
  filter: (file) => !file.endsWith('.map'),
})
console.log(destination)
