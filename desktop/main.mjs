// CitrusMail for the desktop. The web app's own server (the Nuxt build in .output)
// runs inside this process on a local port, and one window shows it. Mail
// passwords still live only in the sealed session cookie, now in this app's
// own browser profile, and settings land in the app's data folder
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, safeStorage, session, shell } from 'electron'
import updater from 'electron-updater'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))

// The brand folder this app was built with (CITRUSMAIL_BRAND_DIR at build
// time): its name, its servers, its images. See "Desktop app" in the README
const brandDir = app.isPackaged
  ? join(process.resourcesPath, 'brand')
  : resolve(process.env.CITRUSMAIL_BRAND_DIR || join(here, '..', 'brand'))

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

// app.env: KEY=value lines, the same variables a hosted instance takes. Only
// NUXT_ settings are read, so a brand can't switch off the app's own guards
function loadBrandEnv() {
  let text
  try {
    text = readFileSync(join(brandDir, 'app.env'), 'utf8')
  } catch {
    return
  }
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*(NUXT_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/)
    if (!match || match[1] === 'NUXT_APP_SECRET') continue
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

loadBrandEnv()
const brand = readJson(join(brandDir, 'desktop.json'))
const appName = brand.productName || process.env.NUXT_PUBLIC_BRAND_NAME || 'CitrusMail'
const DEFAULT_PORT = 51730
const desktopToken = randomBytes(32).toString('hex')

const isOurs = (url) => {
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

// Sign in with Microsoft or Google happens on the provider's own pages, in
// this window, so the cookie that ties the attempt together and the app's
// header both reach the callback. Anything else still opens in the browser
const SIGN_IN_HOSTS = [
  'login.microsoftonline.com', 'login.live.com', 'login.microsoft.com', 'account.live.com', 'device.login.microsoftonline.com',
  'accounts.google.com', 'accounts.youtube.com'
]
const isSignIn = (url) => {
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'https:' && SIGN_IN_HOSTS.some(host => hostname === host || hostname.endsWith(`.${host}`))
  } catch {
    return false
  }
}

// Google refuses to sign in inside an embedded browser it recognises
// (disallowed_useragent), and it recognises Electron by its user agent.
// Without the Electron and app tokens the window reads as the Chrome it is
app.userAgentFallback = app.userAgentFallback.split(' ')
  .filter(token => !/^[\w-]+\/[\d.]+$/.test(token) || /^(Mozilla|AppleWebKit|Chrome|Safari)\//.test(token))
  .join(' ')

// Before anything asks for userData: each brand keeps its own data folder
app.setName(appName)
if (!app.requestSingleInstanceLock()) app.quit()

// The system keychain (Keychain on a Mac, DPAPI on Windows, the Secret Service
// or KWallet on Linux) locks the app secret to this user on this computer.
// Linux without a keyring falls back to a fixed key anyone can read, which
// protects nothing, so there the secret stays as it was. Only works once the
// app is ready
function canSeal() {
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text') return false
  return true
}

// The app secret seals the session cookie, which holds the mail passwords, and
// is half the key to scheduled mail and push subscriptions (server/utils/vault.ts).
// Kept in plain text beside the cookies, a copy of the data folder would open
// all of it, so it's kept encrypted by the system instead.
// The port is kept between launches too: the session cookie and the saved
// appearance belong to the origin, so a new port would sign you out
async function loadConfig() {
  const file = join(app.getPath('userData'), 'desktop.json')
  let config = {}
  try {
    config = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // First launch: nothing saved yet
  }

  const sealed = canSeal()
  if (!sealed) console.warn(`${appName}: no system keychain to encrypt the app secret with, so it is stored unencrypted in ${file}`)

  let secret = config.sessionPassword
  if (config.sessionPasswordEnc) {
    try {
      secret = safeStorage.decryptString(Buffer.from(config.sessionPasswordEnc, 'base64'))
    } catch {
      // Another user or computer, a reinstalled system or a reset keychain:
      // the old secret is gone for good. Quitting leaves everything as it is,
      // in case the keychain was only locked
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        message: `${appName} can't unlock its saved data`,
        detail: 'The system keychain no longer has the key it was locked with. This happens after copying the app\'s data to another computer or user, reinstalling the system or resetting the keychain.\n\n'
          + 'If you continue, you\'ll need to sign in to your mail accounts again, and messages scheduled to send later and new-mail notifications set up on other devices are lost.',
        buttons: ['Continue', 'Quit'],
        defaultId: 0,
        cancelId: 1
      })
      if (response === 1) return undefined
      secret = undefined
    }
  }
  secret ||= randomBytes(32).toString('hex')

  // Kept apart from config, so the secret is never written out by accident
  const save = () => {
    delete config.sessionPassword
    delete config.sessionPasswordEnc
    if (sealed) config.sessionPasswordEnc = safeStorage.encryptString(secret).toString('base64')
    else config.sessionPassword = secret
    writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 })
  }
  return { config, secret, save }
}

function isFree(port) {
  return new Promise((resolve) => {
    const probe = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => probe.close(() => resolve(true)))
      .listen(port, '127.0.0.1')
  })
}

function anyPort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

async function startServer() {
  const data = app.getPath('userData')
  mkdirSync(data, { recursive: true })
  // An existing plain-text secret is encrypted on the next save, the same
  // value, so sessions and saved data keep working
  const loaded = await loadConfig()
  if (!loaded) return undefined
  const { config, secret, save } = loaded
  let port = config.port ?? DEFAULT_PORT
  if (!(await isFree(port))) port = await anyPort()
  config.port = port
  save()

  // The server keeps per-account settings in ./.data, so this puts them here
  process.chdir(data)
  process.env.NITRO_HOST = '127.0.0.1'
  process.env.NITRO_PORT = String(port)
  process.env.NUXT_APP_SECRET = secret
  // Mail servers on this Mac or your network are fine here (Proton Mail Bridge)
  process.env.CITRUSMAIL_DESKTOP = '1'
  // Only this app's window knows this, so nothing else on the Mac can use the server
  process.env.CITRUSMAIL_DESKTOP_TOKEN = desktopToken
  process.env.NUXT_BRAND_DIR = brandDir

  const entry = app.isPackaged
    ? join(process.resourcesPath, 'output', 'server', 'index.mjs')
    : join(here, '..', '.output', 'server', 'index.mjs')
  await import(pathToFileURL(entry).href)

  const origin = `http://127.0.0.1:${port}`
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(origin)
      return origin
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  throw new Error(`The mail server inside ${appName} did not start`)
}

let origin
let win
let quitting = false
app.on('before-quit', () => (quitting = true))

function openWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: appName,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1917' : '#f5f5f4',
    show: false,
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      // Closed on a Mac, the window is only hidden and keeps checking for new
      // mail; throttled, those checks would slow to a crawl
      backgroundThrottling: false
    }
  })
  win.once('ready-to-show', () => win.show())

  // Links in messages open in the browser, never inside the app. The one
  // exception is the app's own server: an attachment link opens in a new tab
  // on the web, but a browser has neither the session cookie nor the secret
  // header, so here the app downloads it itself instead
  const external = url => /^(https?|mailto):/i.test(url) && shell.openExternal(url)
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url)) win.webContents.downloadURL(url)
    else external(url)
    return { action: 'deny' }
  })
  // Downloads land in the Downloads folder (a new name if taken) and the
  // Finder shows the file when it's done. No save dialog to click through
  win.webContents.session.on('will-download', (_event, item) => {
    const dir = app.getPath('downloads')
    const name = item.getFilename() || 'attachment'
    const [stem, ext] = name.match(/^(.*?)(\.[^.]*)?$/).slice(1)
    let path = join(dir, name)
    for (let n = 2; existsSync(path); n++) path = join(dir, `${stem} ${n}${ext || ''}`)
    item.setSavePath(path)
    item.once('done', (_e, state) => {
      if (state === 'completed') shell.showItemInFolder(path)
    })
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (isOurs(url) || isSignIn(url)) return
    event.preventDefault()
    external(url)
  })
  win.webContents.on('will-redirect', (event, url) => {
    if (!isOurs(url) && !isSignIn(url)) event.preventDefault()
  })
  // The message frame (about:srcdoc) can't be navigated anywhere either
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame || isOurs(event.url) || event.url === 'about:srcdoc') return
    event.preventDefault()
    external(event.url)
  })

  // On a Mac, closing the window hides it, so new-mail notifications keep coming.
  // Quitting (Cmd+Q, the Dock or the tray) really closes it
  win.on('close', (event) => {
    if (quitting || process.platform !== 'darwin') return
    event.preventDefault()
    win.hide()
  })
  win.on('closed', () => (win = undefined))
  win.loadURL(`${origin}/mail/INBOX`)
}

app.on('second-instance', () => win && showWindow())

// On a Mac the app stays open with no windows, and the Dock icon reopens one
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('activate', () => {
  if (win) win.show()
  else if (origin) openWindow()
})

/** Brings the window back (it may be hidden behind a closed window) and in front */
function showWindow() {
  if (!win) return openWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  app.focus({ steal: true })
}

// New-mail banners come from this process, so they show with the app's own
// icon and name, work with the window closed, and clicking one brings the
// window back. Only the app's own page may ask for one
const text = (value, max) => (typeof value === 'string' ? value : '').replace(/\s+/g, ' ').trim().slice(0, max)
ipcMain.handle('citrusmail:notify', (event, notice) => {
  if (!win || event.sender !== win.webContents || !isOurs(event.sender.getURL())) return false
  if (!Notification.isSupported()) return false
  const title = text(notice?.title, 120) || appName
  const body = text(notice?.body, 240)
  const open = notice?.open && typeof notice.open === 'object'
    ? { mailbox: text(notice.open.mailbox, 254), folder: text(notice.open.folder, 500), id: text(notice.open.id, 100) }
    : undefined
  // The app plays its own sound (Settings → Notifications), so the system stays quiet
  const banner = new Notification({ title, body, silent: true })
  banner.on('click', () => {
    showWindow()
    if (open && win) win.webContents.send('citrusmail:open', open)
  })
  banner.show()
  return true
})

function lockDownSession() {
  const ses = session.defaultSession
  // The only permissions the app uses: copying text (hover-to-copy addresses)
  // and new-mail banners
  const allowed = new Set(['clipboard-sanitized-write', 'notifications'])
  ses.setPermissionRequestHandler((contents, permission, callback) => callback(allowed.has(permission) && isOurs(contents.getURL())))
  ses.setPermissionCheckHandler((contents, permission) => allowed.has(permission) && !!contents && isOurs(contents.getURL()))
  // The secret header only ever goes to the app's own server, never to an
  // image host a message points at
  ses.webRequest.onBeforeSendHeaders({ urls: [`${origin}/*`] }, (details, callback) => {
    callback({ requestHeaders: { ...details.requestHeaders, 'x-citrusmail-desktop': desktopToken } })
  })
}

// Updates: the app looks at the release feed (`publish` in
// electron-builder.config.cjs) on launch and every few hours, downloads a
// newer version quietly, and asks once it is ready. Only a signed build can
// update itself on a Mac, so an ad-hoc build just logs and carries on
const { autoUpdater } = updater
const CHECK_EVERY = 4 * 60 * 60 * 1000
let updateAsked = false

function startUpdates() {
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = null
  autoUpdater.on('error', error => console.warn('Update check failed:', String(error?.message ?? error).split('\n')[0]))
  autoUpdater.on('update-downloaded', async ({ version }) => {
    if (updateAsked) return
    updateAsked = true
    const { response } = await dialog.showMessageBox(win ?? undefined, {
      type: 'info',
      message: `${appName} ${version} is ready`,
      detail: 'Restart to finish installing it. Otherwise it installs the next time you quit.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    if (response === 0) {
      quitting = true
      autoUpdater.quitAndInstall()
    }
  })
  const check = () => autoUpdater.checkForUpdates().catch(() => {})
  // A moment after launch, so the window comes first
  setTimeout(check, 15_000)
  setInterval(check, CHECK_EVERY)
}

app.on('web-contents-created', (_event, contents) => {
  // No <webview>, ever
  contents.on('will-attach-webview', event => event.preventDefault())
})

app.whenReady().then(async () => {
  // safeStorage needs the app ready, so the server starts here, not before
  origin = await startServer()
  if (!origin) return app.quit()
  lockDownSession()
  openWindow()
  startUpdates()
})
