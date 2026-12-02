import { readFile } from 'node:fs/promises'

export async function renderWorkbench() {
  const xterm = new URL(import.meta.resolve('@xterm/xterm'))
  const fit = new URL(import.meta.resolve('@xterm/addon-fit'))
  const [template, styles, program, addon, bridge, client, files, locale, manifest] = await Promise.all([
    readFile(new URL('./workbench.html', import.meta.url), 'utf8'),
    readFile(new URL('../css/xterm.css', xterm), 'utf8'),
    readFile(xterm, 'utf8'),
    readFile(fit, 'utf8'),
    readFile(new URL('./bridge.js', import.meta.url), 'utf8'),
    readFile(new URL('./terminal.js', import.meta.url), 'utf8'),
    readFile(new URL('./files.js', import.meta.url), 'utf8'),
    readFile(new URL('./locale.js', import.meta.url), 'utf8'),
    readFile(new URL('../.codex-plugin/plugin.json', import.meta.url), 'utf8'),
  ])
  const scripts = [program, addon, locale, bridge, files, client]
    .map((source) => '<script>' + source.replaceAll(/<\/script/gi, '<\\/script') + '</script>')
    .join('\n')
  return template.replace('<!-- XTERM_STYLES -->', () => '<style>' + styles + '</style>')
    .replace('data-version="development"', () => 'data-version="' + JSON.parse(manifest).version + '"')
    .replace('<!-- WORKBENCH_SCRIPTS -->', () => scripts)
}
