// Gerdr browser bridge.
//
// Gerdr talks to this extension through native messaging: Chrome starts the
// gerdr program registered as "com.gerdr.browser" and relays JSON both ways. Gerdr asks to open a
// tab on a site, then drives that tab with DevTools commands sent through chrome.debugger.
//
// chrome.debugger is not limited by host permissions: attached to any tab it could read every
// cookie in this Chrome profile. So the limits live here, in code that ships with the extension:
//   - only tabs this extension opened for Gerdr are ever attached;
//   - a tab may only be on a site the user allowed (optional host permissions, asked per site);
//     navigating anywhere else detaches the debugger and fails every later command;
//   - only allow-listed DevTools commands are forwarded; cookie, storage, target and browser-wide
//     commands never are.

import { overlay } from './overlay.js'

const HOST = 'com.gerdr.browser'
// The code's own version, written here rather than read from the manifest, and bumped together with manifest.json
// (a Go test checks they match). Chrome loads an unpacked extension's manifest and its service worker separately, so
// after the files change it can keep running the old worker while the manifest already says the new version: that
// left untitled tab groups on every window for days (2026-12-10). hello reports both, and Gerdr asks for a reload
// when they differ.
const VERSION = '0.3.10'

let port = null
// Gerdr has spoken on this port (its hello came through the host): the port alone only says Chrome started a host,
// which may still be looking for Gerdr
let linked = false
// resolved when this connection attempt is settled either way: Gerdr said hello, or the port dropped
let settled = null
let lastActive = 0
// tabId -> { window, blocked: url | null }, mirrored to storage.session so a worker restart keeps it
const owned = new Map()
// grant request key -> { resolve, tab }
const grants = new Map()
// The one window Gerdr's pages open in, each a tab (0.3.9). A window per page left the user with a pile of windows
// to close one by one; tabs in one window are closed together. A separate window rather than tabs in the user's own:
// their tabs stay theirs, and closing it clears every agent page. Kept in storage.session like owned.
let gerdrWindow = null

// ---------- DevTools allow-list ----------

const DOMAINS = new Set(['Page', 'Runtime', 'DOM', 'Input', 'Emulation', 'Log', 'Inspector', 'CSS', 'Network', 'Accessibility', 'Overlay', 'DOMSnapshot', 'Performance'])
const DENIED = new Set([
  // cookies and other sites' data
  'Network.getCookies', 'Network.getAllCookies', 'Network.setCookie', 'Network.setCookies', 'Network.deleteCookies',
  'Network.clearBrowserCookies', 'Network.clearBrowserCache', 'Network.setCookieControls', 'Network.loadNetworkResource',
  'Network.replayXHR', 'Network.setRequestInterception', 'Network.continueInterceptedRequest',
  'Network.takeResponseBodyForInterceptionAsStream', 'Page.getCookies', 'Page.deleteCookie',
  // the tab's lifetime and downloads belong to the extension
  'Page.close', 'Page.crash', 'Page.setDownloadBehavior', 'Page.setBypassCSP',
])

function commandAllowed(method) {
  return DOMAINS.has(method.split('.')[0]) && !DENIED.has(method)
}

// ---------- sites ----------

function sitePattern(url) {
  const u = new URL(url)
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('only http and https pages can be opened: ' + url)
  return `${u.protocol}//${u.hostname}/*`
}

async function siteAllowed(url) {
  if (!url || url === 'about:blank') return true
  let pattern
  try {
    pattern = sitePattern(url)
  } catch {
    return false
  }
  return chrome.permissions.contains({ origins: [pattern] })
}

async function sites() {
  const p = await chrome.permissions.getAll()
  return (p.origins || []).filter((o) => o !== 'https://*/*' && o !== 'http://*/*')
}

// ---------- showing which tab is Gerdr's ----------
// The tab sits in a blue "Gerdr" tab group and the toolbar icon says "AI" on it; while an agent works, the page gets a
// glowing frame plus a cursor that moves to each click (overlay.js). The group came back in 0.3.10 in place of a robot
// in the tab's title, which the user didn't want (2026-12-18): with every page in the one Gerdr window there is one
// group per window, and Gerdr's own close ungroups first, so only a window the user closes leaves a saved group behind.
// Nothing here may make an action fail: every call swallows its errors, and the page-side ones give up
// after a moment because a page paused on an alert never answers.

const BRAND = '#3b7be0' // Gerdr's brand blue (ui/src/index.css --brand)
const OVERLAY = `(${overlay})(${JSON.stringify(BRAND)})`

// The toolbar icon says "AI" while one of Gerdr's tabs is the active one: a second sign besides the title, outside the
// page. Set again on each load (tabs.onUpdated) in case Chrome drops a tab's badge when it navigates.
function badgeTab(tabId) {
  chrome.action.setBadgeBackgroundColor({ tabId, color: BRAND }).catch(() => {})
  chrome.action.setBadgeText({ tabId, text: 'AI' }).catch(() => {})
  chrome.action.setTitle({ tabId, title: chrome.i18n.getMessage('agentTab') || 'Gerdr' }).catch(() => {})
}

const GROUP = 'Gerdr'

// Put the tab in its window's "Gerdr" group, making the group if the window has none yet.
async function groupTab(tabId) {
  try {
    const t = await chrome.tabs.get(tabId)
    const [g] = await chrome.tabGroups.query({ windowId: t.windowId, title: GROUP })
    if (g) {
      await chrome.tabs.group({ tabIds: [tabId], groupId: g.id })
      return
    }
    const id = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId: t.windowId } })
    await chrome.tabGroups.update(id, { title: GROUP, color: 'blue' })
  } catch (e) {
    console.warn('gerdr: tab group', e)
  }
}

async function markTab(tabId) {
  badgeTab(tabId)
  await groupTab(tabId)
  const target = { tabId }
  await chrome.debugger.sendCommand(target, 'Page.addScriptToEvaluateOnNewDocument', { source: OVERLAY }).catch(() => {})
  await chrome.debugger.sendCommand(target, 'Runtime.evaluate', { expression: OVERLAY }).catch(() => {})
}

// After the debugger is gone (released, or the user cancelled it) its new-document script goes with it, but the
// current page keeps the overlay: take it off with a plain content script (works on the sites the user allowed).
function unmarkTab(tabId) {
  chrome.tabs.ungroup(tabId).catch(() => {})
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {})
  chrome.action.setTitle({ tabId, title: 'Gerdr' }).catch(() => {}) // the manifest's default_title
  chrome.scripting
    .executeScript({ target: { tabId }, world: 'MAIN', func: () => window.__gerdrOverlay?.remove() })
    .catch(() => {})
}

function overlayCall(tabId, call) {
  const run = chrome.debugger
    .sendCommand({ tabId }, 'Runtime.evaluate', { expression: `window.__gerdrOverlay?.${call}`, awaitPromise: true, returnByValue: true })
    .catch(() => {})
  return Promise.race([run, new Promise((r) => setTimeout(r, 700))])
}

// An agent's command: light the page's frame (overlay.js active). At most once a second per tab, as `wait` and the
// like send many; not awaited, so no action waits for it. Not for quiet commands (cdp below).
const lit = new Map() // tab → when its frame was last lit
function showActive(tabId) {
  const now = Date.now()
  if (now - (lit.get(tabId) || 0) < 1000) return
  lit.set(tabId, now)
  overlayCall(tabId, 'active()')
}

// before a mouse event reaches the page: glide the cursor there (waiting, so the user sees where it goes), ripple on press
async function showPointer(tabId, p) {
  if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') return
  if (p.type === 'mouseMoved') await overlayCall(tabId, `move(${p.x}, ${p.y})`)
  else if (p.type === 'mousePressed') await overlayCall(tabId, `move(${p.x}, ${p.y}), window.__gerdrOverlay?.press()`)
}

// ---------- connection to Gerdr ----------

async function profileId() {
  let { id } = await chrome.storage.local.get('id')
  if (!id) {
    id = 'gerdr-' + crypto.randomUUID()
    await chrome.storage.local.set({ id })
  }
  return id
}

function send(msg) {
  if (!port) return
  try {
    port.postMessage(msg)
  } catch (e) {
    console.warn('gerdr: send failed', e)
  }
}

async function hello() {
  const { name = '' } = await chrome.storage.local.get('name')
  return { id: await profileId(), name, version: VERSION, manifest: chrome.runtime.getManifest().version, ua: navigator.userAgent, sites: await sites(), lastActive }
}

// The name the user gives this profile in the popup ("Work"), so they can tell an agent which Chrome to use.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.name) send({ event: 'name', name: changes.name.newValue || '' })
})

// Why the last connection ended, kept across worker restarts and shown in the popup: a profile that stopped
// reconnecting (2026-11-25) left nothing to go on but "Not connected". The host's own side is in Gerdr's data dir,
// logs/browser-host.log.
function dropped(why) {
  chrome.storage.local.set({ lastDrop: { at: Date.now(), why: why || '' } })
}

function connect() {
  if (port) return
  let done
  settled = new Promise((r) => (done = r))
  try {
    port = chrome.runtime.connectNative(HOST)
  } catch (e) {
    console.warn('gerdr: connectNative', e)
    dropped(String(e?.message || e))
    done()
    return
  }
  port.onMessage.addListener((msg) => {
    if (!linked) {
      linked = true
      done()
    }
    onRequest(msg)
  })
  port.onDisconnect.addListener(() => {
    // Gerdr isn't running (or isn't installed): try again from the alarm
    const why = chrome.runtime.lastError?.message
    console.info('gerdr: disconnected', why)
    dropped(why || (linked ? 'host exited' : 'host exited before reaching Gerdr'))
    port = null
    linked = false
    chrome.storage.session.set({ connected: false })
    done()
  })
  chrome.storage.session.set({ connected: true })
  hello().then((h) => send({ event: 'hello', ...h }))
}

async function restore() {
  const { owned: saved, gerdrWindow: win } = await chrome.storage.session.get(['owned', 'gerdrWindow'])
  for (const [tab, info] of Object.entries(saved || {})) owned.set(Number(tab), info)
  gerdrWindow = win ?? null
}

// Stop debugging every window we hold and forget it: it stays open as an ordinary window of the user's.
async function releaseAll() {
  await restored // the alarm can connect before the saved list is read
  const tabs = [...owned.keys()]
  if (!tabs.length) return
  owned.clear()
  persist()
  for (const tab of tabs) {
    await chrome.debugger.detach({ tabId: tab }).catch(() => {})
    unmarkTab(tab)
  }
}

function persist() {
  chrome.storage.session.set({ owned: Object.fromEntries(owned) })
}

chrome.runtime.onStartup.addListener(connect)
chrome.runtime.onInstalled.addListener(connect)
chrome.alarms.create('connect', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((a) => a.name === 'connect' && connect())
const restored = restore()
restored.then(connect)

// ---------- events ----------

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return
  lastActive = Date.now()
  send({ event: 'active', at: lastActive })
})

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (owned.has(source.tabId)) send({ event: 'cdp', tab: source.tabId, method, params })
})

chrome.debugger.onDetach.addListener((source, reason) => {
  if (!owned.has(source.tabId)) return
  unmarkTab(source.tabId)
  // canceled_by_user: the user clicked "Cancel" on Chrome's debugging bar
  send({ event: 'detached', tab: source.tabId, reason })
})

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId !== gerdrWindow) return
  gerdrWindow = null
  chrome.storage.session.set({ gerdrWindow: null })
})

chrome.tabs.onRemoved.addListener((tabId) => {
  lit.delete(tabId)
  if (owned.delete(tabId)) {
    persist()
    send({ event: 'closed', tab: tabId })
  }
  for (const [id, g] of grants) if (g.tab === tabId) finishGrant(id, false)
})

chrome.tabs.onUpdated.addListener(async (tabId, change) => {
  const info = owned.get(tabId)
  if (info && !info.blocked && change.status === 'complete') badgeTab(tabId)
  if (!info || !change.url) return
  if (await siteAllowed(change.url)) {
    if (info.blocked) {
      info.blocked = null
      persist()
    }
    return
  }
  info.blocked = change.url
  persist()
  chrome.debugger.detach({ tabId }).catch(() => {})
  unmarkTab(tabId)
  send({ event: 'blocked', tab: tabId, url: change.url })
})

chrome.permissions.onAdded.addListener(async () => send({ event: 'sites', sites: await sites() }))
chrome.permissions.onRemoved.addListener(async () => send({ event: 'sites', sites: await sites() }))

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return
  if (msg?.type === 'grant') finishGrant(msg.req, !!msg.granted)
  if (msg?.type === 'status') {
    // opening the popup is a reconnect, not only a look: waiting for the next alarm is what left a profile showing
    // "Not connected" with nothing happening
    if (!port) connect()
    const wait = linked ? Promise.resolve() : Promise.race([settled, new Promise((r) => setTimeout(r, 2000))])
    wait.then(async () => {
      const { lastDrop } = await chrome.storage.local.get('lastDrop')
      reply({ connected: !!port && linked, lastDrop })
    })
    return true
  }
})

// A new tab for a Gerdr page: in Gerdr's window while it is open (a normal window; the user may have turned it into
// something else), else in a new one. The new tab is made the window's front tab, so the page an agent opened last
// is the one showing there (a background tab gets no frames for the Browser pane and its animations stop); not
// focused unless asked, so it doesn't take the user's keyboard.
async function openTab(a) {
  const win = gerdrWindow != null ? await chrome.windows.get(gerdrWindow).catch(() => null) : null
  if (win && win.type === 'normal') {
    const t = await chrome.tabs.create({ windowId: win.id, url: 'about:blank', active: true })
    if (a.focused) await chrome.windows.update(win.id, { focused: true })
    return { tab: t.id, window: win.id }
  }
  const w = await chrome.windows.create({ url: 'about:blank', type: 'normal', focused: !!a.focused, width: a.width || 1280, height: a.height || 900 })
  gerdrWindow = w.id
  chrome.storage.session.set({ gerdrWindow })
  return { tab: w.tabs[0].id, window: w.id }
}

function finishGrant(key, granted) {
  const g = grants.get(key)
  if (!g) return
  grants.delete(key)
  chrome.tabs.remove(g.tab).catch(() => {})
  g.resolve({ granted })
}

// ---------- requests from Gerdr ----------

async function onRequest(msg) {
  const { id, op, args = {} } = msg || {}
  try {
    const result = await handle(op, args)
    send({ id, ok: true, result: result ?? null })
  } catch (e) {
    send({ id, ok: false, error: String(e?.message || e), code: e?.code })
  }
}

function fail(message, code) {
  const e = new Error(message)
  e.code = code
  return e
}

async function ownedTab(tab) {
  const info = owned.get(tab)
  if (!info) throw fail('not a tab Gerdr opened: ' + tab, 'not_owned')
  if (info.blocked) throw fail('the page left the allowed sites: ' + info.blocked, 'blocked')
  const t = await chrome.tabs.get(tab).catch(() => null)
  if (!t) throw fail('the tab was closed', 'closed')
  const url = t.pendingUrl || t.url
  if (!(await siteAllowed(url))) throw fail('the page left the allowed sites: ' + url, 'blocked')
  return { info, tab: t }
}

async function handle(op, a) {
  switch (op) {
    case 'hello':
      // Gerdr asks this at the start of every connection. It keeps no pages across its own restart (an update) or a
      // lost connection, so windows still attached from before could never be driven or closed again, and Chrome's
      // "started debugging this browser" bar stayed up for good (2026-12-17). Hand them to the user first.
      await releaseAll()
      return hello()

    case 'sites':
      return sites()

    case 'grant': {
      // chrome.permissions.request needs a click: open our own page with an Allow button.
      // multi: Gerdr asks every connected Chrome profile at once; the user allows it in the one signed in to the site,
      // and Gerdr cancels the others (cancel_grant).
      const pattern = sitePattern(a.url)
      if (await chrome.permissions.contains({ origins: [pattern] })) return { granted: true }
      const key = a.key || crypto.randomUUID()
      const q = new URLSearchParams({ req: key, origin: pattern, why: a.why || '', multi: a.multi ? '1' : '', who: a.who || '' })
      const win = await chrome.windows.create({ url: chrome.runtime.getURL('grant.html?' + q), type: 'popup', width: 520, height: a.multi ? 470 : 420, focused: true })
      return new Promise((resolve) => grants.set(key, { resolve, tab: win.tabs[0].id }))
    }

    case 'cancel_grant':
      finishGrant(a.key, false)
      return null

    case 'revoke':
      return chrome.permissions.remove({ origins: [a.origin] })

    case 'open': {
      if (!(await siteAllowed(a.url))) throw fail('Gerdr is not allowed on ' + new URL(a.url).hostname + ' yet', 'not_granted')
      const { tab, window } = await openTab(a)
      owned.set(tab, { window, blocked: null })
      persist()
      try {
        await chrome.debugger.attach({ tabId: tab }, '1.3')
      } catch (e) {
        owned.delete(tab)
        persist()
        chrome.tabs.remove(tab).catch(() => {})
        throw e
      }
      await markTab(tab)
      if (a.url && a.url !== 'about:blank') await chrome.tabs.update(tab, { url: a.url })
      return { tab, window }
    }

    case 'close': {
      const info = owned.get(a.tab)
      if (!info) return null
      owned.delete(a.tab)
      persist()
      await chrome.debugger.detach({ tabId: a.tab }).catch(() => {})
      const t = await chrome.tabs.get(a.tab).catch(() => null)
      if (!t) return null
      // ungrouped first: a group that loses its last tab to tabs.remove is kept as a saved group in the bookmarks bar
      await chrome.tabs.ungroup(a.tab).catch(() => {})
      // only our tab: the window goes with its last tab
      await chrome.tabs.remove(a.tab).catch(() => {})
      return null
    }

    case 'release': {
      // hand the window to the user (a failed run they were watching): stop debugging it and forget it,
      // so it becomes an ordinary window of theirs
      if (!owned.delete(a.tab)) return null
      persist()
      await chrome.debugger.detach({ tabId: a.tab }).catch(() => {})
      unmarkTab(a.tab)
      return null
    }

    case 'focus': {
      const { tab } = await ownedTab(a.tab)
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' })
      await chrome.tabs.update(tab.id, { active: true })
      return null
    }

    case 'window': {
      const { tab } = await ownedTab(a.tab)
      return { window: tab.windowId }
    }

    case 'cdp': {
      if (!commandAllowed(a.method)) throw fail('not allowed: ' + a.method, 'denied')
      await ownedTab(a.tab)
      if (a.method === 'Page.navigate' && !(await siteAllowed(a.params?.url))) {
        throw fail('Gerdr is not allowed on ' + a.params?.url, 'not_granted')
      }
      const target = { tabId: a.tab }
      // quiet: not the agent's doing. Input a person makes themselves (Gerdr's Browser pane forwarding their mouse):
      // they see their own pointer, and waiting for the glide would make it lag. The pane's screencast and sizing:
      // they would keep the "agent at work" frame lit for as long as the pane is open.
      if (!a.quiet) showActive(a.tab)
      if (a.method === 'Input.dispatchMouseEvent' && !a.quiet) await showPointer(a.tab, a.params)
      if (a.method === 'Page.captureScreenshot') {
        // the frame and cursor are for the user, not in the agent's picture
        await overlayCall(a.tab, 'hide(true)')
        try {
          return await chrome.debugger.sendCommand(target, a.method, a.params || {})
        } finally {
          overlayCall(a.tab, 'hide(false)')
        }
      }
      return chrome.debugger.sendCommand(target, a.method, a.params || {})
    }

    default:
      throw fail('unknown op ' + op, 'unknown')
  }
}
