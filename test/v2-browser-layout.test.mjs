import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { renderWorkbench } from '../plugins/codex-ssh-tunnel/workbench/resource.mjs'

async function findBrowser() {
  const candidates = [
    process.env.CODEX_SSH_BROWSER,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)
  for (const path of candidates) {
    try {
      await access(path)
      return path
    } catch {}
  }
  return null
}

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    let seq = 0
    const pending = new Map()
    const events = []
    ws.addEventListener('open', () => {
      resolve({
        call(method, params = {}) {
          const id = ++seq
          return new Promise((res, rej) => {
            pending.set(id, { res, rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
        },
        events,
        close: () => ws.close(),
      })
    })
    ws.addEventListener('message', (msg) => {
      const data = JSON.parse(msg.data)
      if (data.id !== undefined && pending.has(data.id)) {
        const { res, rej } = pending.get(data.id)
        pending.delete(data.id)
        if (data.error) rej(new Error(data.error.message))
        else res(data.result)
      } else if (data.method) {
        events.push(data)
      }
    })
    ws.addEventListener('error', reject)
  })
}

const browserPath = await findBrowser()

test('real Chromium renders responsive 320/480/720px and 125% zoom layouts without horizontal overflow or low contrast', {
  skip: !browserPath,
  timeout: 45000,
}, async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'codex-ssh-browser-'))
  const workbenchHtml = await renderWorkbench()
  const server = createServer((req, res) => {
    if (req.url === '/workbench.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(workbenchHtml)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><body style="margin:0"><iframe id="app" src="/workbench.html" style="border:0;width:100vw;height:100vh;display:block"></iframe>
<script>
const frame = document.getElementById('app');
window.__hostTheme = 'dark';
const hosts = [
  { id: 'h1', name: 'Prod Gateway', host: '10.120.44.88', port: 22, username: 'ops', authMethod: 'key', trusted: true, grantsCount: 2, endpointVersion: 1, grantedToCurrent: true },
  { id: 'h2', name: 'Very-Long-Hostname-Alias-Check.internal.example.org', host: 'long-sub.region-us-east-99.internal.example.org', port: 2222, username: 'deploy_bot', authMethod: 'password', trusted: false, grantsCount: 0, endpointVersion: 1, grantedToCurrent: false },
];
const sessions = [
  { id: 's1', hostId: 'h1', state: 'connected', sftp: true, terminal: 'open' },
  { id: 's2', hostId: 'h1', state: 'connected', sftp: false, terminal: 'open' },
];
window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || msg.jsonrpc !== '2.0' || msg.id === undefined) return;
  const reply = (result) => frame.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result }, '*');
  if (msg.method === 'ui/initialize') {
    reply({
      hostContext: { locale: 'zh-CN', theme: window.__hostTheme, availableDisplayModes: ['inline', 'fullscreen'], displayMode: 'fullscreen' },
      hostCapabilities: { message: { text: {} } },
    });
  } else if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    if (name === 'workbench_snapshot') {
      reply({ structuredContent: { status: 'OK', projectRoot: 'E:\\\\Workspaces\\\\Long-Project-Name\\\\Codex-App-Core', projectName: 'Codex-App-Core', grantToken: 'tok-1', hosts, pendingFingerprints: [], sessions, uiPreferences: { language: 'auto' } } });
    } else if (name === 'read_session') {
      reply({ structuredContent: { text: 'tester@prod:~$ \\r\\n', cursor: 17, generation: 1, state: 'connected', terminal: 'open', hasMore: false } });
    } else if (name === 'list_project_files') {
      reply({ structuredContent: { path: '.', entries: [{ name: 'README.md', kind: 'file' }, { name: 'src', kind: 'directory' }], nextOffset: null } });
    } else if (name === 'sftp_list') {
      reply({ structuredContent: { path: '/home/ops', entries: [{ name: 'artifact.bin', kind: 'file' }, { name: 'logs', kind: 'directory' }], nextOffset: null } });
    } else if (name === 'inspect_openssh_preview') {
      reply({ structuredContent: { path: '~/.ssh/config', missing: false, entries: [{ name: 'bastion', host: '198.51.100.10', port: 22, username: 'ops', identityFile: 'C:\\\\Keys\\\\id_ed25519', warnings: [], collision: null }] } });
    } else {
      reply({ structuredContent: {} });
    }
  }
});
</script></body></html>`)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const userDataDir = join(scratch, 'profile')
  const chrome = spawn(browserPath, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })

  let browserWsUrl = ''
  const deadline = Date.now() + 10000
  let stderrBuf = ''
  chrome.stderr.setEncoding('utf8')
  chrome.stderr.on('data', (chunk) => {
    stderrBuf += chunk
    const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/)
    if (m) browserWsUrl = m[1]
  })
  while (!browserWsUrl && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.ok(browserWsUrl, 'Headless browser DevTools endpoint must start')

  t.after(async () => {
    try { await browser.call('Browser.close') } catch {}
    await new Promise((resolve) => {
      if (chrome.exitCode !== null || chrome.killed) return resolve()
      const timer = setTimeout(() => { try { chrome.kill() } catch {}; resolve() }, 1500)
      chrome.once('exit', () => { clearTimeout(timer); resolve() })
      try { chrome.kill() } catch {}
    })
    server.close()
    await rm(scratch, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
  })

  const browser = await connectCdp(browserWsUrl)
  const targets = await browser.call('Target.getTargets')
  const pageTarget = targets.targetInfos.find((info) => info.type === 'page')
  const pageWs = browserWsUrl.replace(/\/devtools\/browser\/.*$/, `/devtools/page/${pageTarget.targetId}`)
  const page = await connectCdp(pageWs)
  t.after(() => {
    page.close()
    browser.close()
  })

  await page.call('Page.enable')
  await page.call('Runtime.enable')
  await page.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 760, deviceScaleFactor: 1.25, mobile: false })
  await page.call('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  await new Promise((r) => setTimeout(r, 500))

  const inspectScript = `(() => {
    const doc = document.getElementById('app').contentDocument;
    const win = doc.defaultView;
    function parseRgba(s) {
      const m = String(s).match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
      return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
    }
    function relLum({ r, g, b }) {
      return [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      }).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
    }
    function effectiveBg(el) {
      let cur = el;
      while (cur && cur.nodeType === 1) {
        const bg = parseRgba(win.getComputedStyle(cur).backgroundColor);
        if (bg && bg.a > 0.5) return bg;
        cur = cur.parentElement;
      }
      return parseRgba(win.getComputedStyle(doc.body).backgroundColor) || { r: 255, g: 255, b: 255, a: 1 };
    }
    function contrast(el) {
      const fg = parseRgba(win.getComputedStyle(el).color);
      const bg = effectiveBg(el);
      if (!fg || !bg) return 21;
      const l1 = relLum(fg), l2 = relLum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    }
    const visibleEls = Array.from(doc.querySelectorAll('h1, button, select, .badge, .muted, .row-title, .row-sub'))
      .filter((el) => {
        const st = win.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return st.display !== 'none' && st.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      });
    const minContrast = Math.min(...visibleEls.map(contrast));
    const lowContrast = visibleEls
      .map((el) => ({ id: el.id || el.className, text: el.textContent.trim().slice(0, 30), ratio: Number(contrast(el).toFixed(2)) }))
      .filter((x) => x.ratio < 4.5);
    return {
      innerWidth: win.innerWidth,
      scrollWidth: doc.documentElement.scrollWidth,
      overflow: doc.documentElement.scrollWidth > win.innerWidth,
      minContrast: Number(minContrast.toFixed(2)),
      lowContrast,
      hasAuth: Boolean(doc.getElementById('tab-auth')),
    };
  })()`

  for (const vp of [
    { width: 320, height: 760, scale: 1.25 },
    { width: 480, height: 760, scale: 1 },
    { width: 720, height: 820, scale: 1 },
  ]) {
    await page.call('Emulation.setDeviceMetricsOverride', {
      width: vp.width, height: vp.height, deviceScaleFactor: vp.scale, mobile: false,
    })
    for (const tabId of ['tab-sessions', 'tab-auth', 'tab-hosts']) {
      await page.call('Runtime.evaluate', {
        expression: `document.getElementById('app').contentDocument.getElementById('${tabId}').click()`,
      })
      await new Promise((r) => setTimeout(r, 100))
      const evalRes = await page.call('Runtime.evaluate', { expression: inspectScript, returnByValue: true })
      const metrics = evalRes.result.value
      assert.equal(metrics.overflow, false, `Overflow detected at ${vp.width}px on ${tabId}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`)
      assert.deepEqual(metrics.lowContrast, [], `Contrast below 4.5:1 at ${vp.width}px on ${tabId}`)
    }
  }

  // Test light theme too!
  await page.call('Runtime.evaluate', {
    expression: `document.getElementById('app').contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } }, '*')`,
  })
  await new Promise((r) => setTimeout(r, 80))
  const lightMetrics = (await page.call('Runtime.evaluate', { expression: inspectScript, returnByValue: true })).result.value
  assert.equal(lightMetrics.overflow, false)
  assert.deepEqual(lightMetrics.lowContrast, [])

  // Verify copyable endpoint on Auth page does NOT toggle checkbox, and IME Enter + keyboard tablist work in real Chromium
  await page.call('Runtime.evaluate', {
    expression: `(() => {
      const d = document.getElementById('app').contentDocument;
      d.getElementById('tab-auth').click();
      const before = d.querySelector('#auth-host-list input[type="checkbox"]').checked;
      d.querySelector('#auth-host-list .row-sub').click();
      window.__checkboxUnchanged = d.querySelector('#auth-host-list input[type="checkbox"]').checked === before;
    })()`,
  })
  const authCheck = (await page.call('Runtime.evaluate', { expression: 'window.__checkboxUnchanged', returnByValue: true })).result.value
  assert.equal(authCheck, true, 'Clicking selectable endpoint text must never toggle authorization checkbox')

  // Verify keyboard ArrowLeft on tab-auth moves focus/active tab cleanly to tab-hosts (or ArrowRight -> tab-hosts)
  await page.call('Runtime.evaluate', {
    expression: `(() => {
      const d = document.getElementById('app').contentDocument;
      const tabAuth = d.getElementById('tab-auth');
      tabAuth.focus();
      tabAuth.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    })()`,
  })
  const tabMovedToHosts = (await page.call('Runtime.evaluate', {
    expression: `document.getElementById('app').contentDocument.getElementById('page-hosts').hidden === false`,
    returnByValue: true,
  })).result.value
  assert.equal(tabMovedToHosts, true, 'ArrowRight keyboard navigation must activate Host Library')

  // Enter session s1 (Terminal+SFTP) -> open Files -> verify narrow switcher at 320px, IME Enter guard, & s2 terminal-only gate
  await page.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 760, deviceScaleFactor: 1.25, mobile: false })
  await page.call('Runtime.evaluate', {
    expression: `(() => {
      const d = document.getElementById('app').contentDocument;
      d.getElementById('tab-sessions').click();
      const s1Buttons = d.querySelectorAll('#sessions-list .card-row')[0].querySelectorAll('button');
      s1Buttons[1].click(); // Files button on s1
    })()`,
  })
  await new Promise((r) => setTimeout(r, 150))
  const narrowFilesMetrics = (await page.call('Runtime.evaluate', { expression: inspectScript, returnByValue: true })).result.value
  assert.equal(narrowFilesMetrics.overflow, false, 'Files view at 320px must not overflow')
  assert.deepEqual(narrowFilesMetrics.lowContrast, [])

  // Real Chromium IME guard check: dispatching keydown Enter during IME composition must not clear or reload path
  const imeBlocked = (await page.call('Runtime.evaluate', {
    expression: `(() => {
      const d = document.getElementById('app').contentDocument;
      const input = d.getElementById('remote-path');
      input.value = '/pending-pinyin';
      const ev = new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, cancelable: true, bubbles: true });
      return input.dispatchEvent(ev); // false means preventDefault called; true means ignored during IME composition
    })()`,
    returnByValue: true,
  })).result.value
  assert.equal(imeBlocked, true, 'IME composing Enter must NOT be intercepted as submit')

  // Clicking Files on terminal-only session s2 opens SFTP disabled gate without horizontal overflow
  await page.call('Runtime.evaluate', {
    expression: `(() => {
      const d = document.getElementById('app').contentDocument;
      const s2Buttons = d.querySelectorAll('#sessions-list .card-row')[1].querySelectorAll('button');
      s2Buttons[1].click(); // Files button on s2 (sftp: false)
    })()`,
  })
  await new Promise((r) => setTimeout(r, 80))
  const gateCheck = (await page.call('Runtime.evaluate', {
    expression: `(() => {
      const d = document.getElementById('app').contentDocument;
      return !d.getElementById('files-disabled-gate').hidden && d.getElementById('files-workspace').hidden;
    })()`,
    returnByValue: true,
  })).result.value
  assert.equal(gateCheck, true, 'Terminal-only session Files view must show disabled SFTP gate')

  // Optional screenshot verification in test scratch / if requested
  if (process.env.CODEX_SSH_SCREENSHOT_DIR) {
    await mkdir(process.env.CODEX_SSH_SCREENSHOT_DIR, { recursive: true })
    await page.call('Emulation.setDeviceMetricsOverride', { width: 320, height: 760, deviceScaleFactor: 1.25, mobile: false })
    await page.call('Runtime.evaluate', {
      expression: `(() => {
        const app = document.getElementById('app');
        app.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark' } }, '*');
        app.contentDocument.querySelectorAll('#sessions-list .card-row')[0].querySelectorAll('button')[1].click();
      })()`,
    })
    await new Promise((r) => setTimeout(r, 80))
    const filesShot = await page.call('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(process.env.CODEX_SSH_SCREENSHOT_DIR, 'files-320-dark.png'), Buffer.from(filesShot.data, 'base64'))

    await page.call('Runtime.evaluate', {
      expression: `document.getElementById('app').contentDocument.getElementById('tab-auth').click()`,
    })
    await new Promise((r) => setTimeout(r, 80))
    const authShot = await page.call('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(process.env.CODEX_SSH_SCREENSHOT_DIR, 'auth-320-dark.png'), Buffer.from(authShot.data, 'base64'))

    await page.call('Runtime.evaluate', {
      expression: `(() => {
        const app = document.getElementById('app');
        app.contentWindow.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'light' } }, '*');
        app.contentDocument.getElementById('tab-hosts').click();
      })()`,
    })
    await new Promise((r) => setTimeout(r, 80))
    const hostsShot = await page.call('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(process.env.CODEX_SSH_SCREENSHOT_DIR, 'hosts-320-light.png'), Buffer.from(hostsShot.data, 'base64'))
  }
})
