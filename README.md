# CitrusMail - by [Faivelo](https://faivelo.com)

An open-source mail, calendar and contacts client for any provider, built with [Nuxt 4](https://nuxt.com) and [Nuxt UI 4](https://ui.nuxt.com).

[![As seen on Open Source Alternatives](https://www.opensourcealternatives.to/badge-osa.svg)](https://www.opensourcealternatives.to)

![CitrusMail showing an inbox with a message open](.github/screenshot.webp)

- **Mail** over IMAP, POP3 or [JMAP](#jmap), sending over SMTP (or through the JMAP server)
- **Calendar** over CalDAV, using the [Nuxt UI calendar template](https://github.com/nuxt-ui-templates/calendar): day, week, month and year views, drag and drop, and quick events
- **Contacts** over CardDAV
- **Swipe between sections**: two fingers sideways on a trackpad slide between Mail, Calendar and Contacts, like spaces in Arc
- **Composer** built on the Nuxt UI `UEditor`, adapted from the [editor template](https://github.com/nuxt-ui-templates/editor): it docks in the corner so the app stays usable, folds down to a bar, opens out large for a long message, and has send later
- **Search** that marks what matched, in the list and in the open message, as you type, with no search index
- **Read receipts**: Delivered, Opened or Bounced on the messages you track
- **AI** with your own key for Anthropic (Claude), OpenAI, Google Gemini, xAI Grok or Perplexity: summaries, AI Reply, and questions across your mail
- **Translation** of messages you receive and replies you write
- **Signatures** for each mailbox you send from, written in the app or pasted as HTML
- **Notifications** for new mail, and one-click unsubscribe

## Three ways to use it

| | Who sets up the mail servers | What people see at sign-in |
| --- | --- | --- |
| **The open template** (`pnpm dev`) | Nobody: CitrusMail looks them up from the address | Email and password, plus optional server settings |
| **On your website** | You, once, in the environment ([below](#lock-it-to-your-companys-servers-optional)) | Email and password only |
| **Your own desktop app** | You, in a brand folder, before you build ([below](#desktop-app)) | Email and password only |

Set a mail server in the environment and every server option disappears from the app: the sign-in page asks only for an email and a password, and Settings has no server fields.

## Need mailboxes to go with it?

CitrusMail is only the client. It works with any IMAP, POP3 or JMAP server, so you can keep the mail host you already have.

If you are building a mail app for your own clients and don't have a mail host yet, [Faivelo](https://faivelo.com) (who make CitrusMail) host mail on your clients' domains. The [partner tier](https://faivelo.com/partners) is priced per domain, from $3 a month, with unlimited mailboxes on each one. It includes IMAP, SMTP and JMAP, webmail and setup emails in your brand, and an API to create customers, domains and mailboxes from code. Then set the server variables [below](#lock-it-to-your-companys-servers-optional) so your app only asks for an email and a password.

## Sign in with an email and a password

There is nothing to configure. Type your address, and CitrusMail finds the servers in this order:

1. Built-in settings for Gmail, iCloud, Outlook, Yahoo, Fastmail, Zoho, GMX, Yandex and Proton Bridge
2. The domain's own autoconfig file, then Thunderbird's ISP database (also looked up by MX, so Google Workspace and Microsoft 365 domains work)
3. DNS SRV records (RFC 6186 for mail, RFC 6764 for CalDAV and CardDAV)
4. Common hostnames such as `imap.example.com`, probed before they are used

When the domain or its mail host also answers on `/.well-known/jmap`, CitrusMail signs in over JMAP, and falls back to IMAP if that doesn't work (see [JMAP](#jmap)).

If a provider needs an app password, the sign-in page says so and links to the page where you create one. Every setting can also be entered by hand under **Server settings**.

There is no database. The account settings, including the password, are stored in an encrypted, HTTP-only session cookie in your browser. Nothing is stored on the server.

To open fast after a reload, the browser keeps a copy of what it already fetched (IndexedDB): folders, calendars and their events, contacts and the last 300 messages read. The copy shows at once while the server is asked again, and the server's answer replaces it. Signing out of a mailbox deletes its copy.

## Run it

```bash
pnpm install
pnpm dev
```

`pnpm test` runs the unit tests (vitest), `pnpm lint` and `pnpm typecheck` the checks CI runs.

To stay signed in when the dev server restarts, give it a fixed secret once. Without one, Nuxt makes up a new secret on each start and the old sign-in no longer opens:

```bash
echo "NUXT_APP_SECRET=$(openssl rand -base64 32)" >> .env
```

In production, set a secret for sealing sessions:

```bash
NUXT_APP_SECRET=$(openssl rand -base64 32)
pnpm build && node .output/server/index.mjs
```

It runs anywhere Nuxt runs, including Node, Docker, Vercel and Netlify. A long-running Node server keeps IMAP connections warm between requests, so it feels fastest there.

## Sign in with Microsoft

Microsoft 365 and Outlook.com mailboxes take no password from mail apps any more (their IMAP server answers `LOGINDISABLED`), so CitrusMail signs them in with Microsoft instead. That needs an app registration in [Microsoft Entra](https://entra.microsoft.com), once, about five minutes:

1. **Identity → Applications → App registrations → New registration.** Any name. Supported account types: *Accounts in any organizational directory and personal Microsoft accounts*.
2. **Authentication → Add a platform.** For a hosted copy, *Web* with the redirect URI `https://your-host/api/oauth/microsoft/callback`. For the desktop app, *Mobile and desktop applications* with `http://127.0.0.1:51730/api/oauth/microsoft/callback` (the port the app keeps). Set *Allow public client flows* to Yes.
3. **API permissions → Add → APIs my organization uses → Office 365 Exchange Online**, delegated: `IMAP.AccessAsUser.All` and `SMTP.Send`. Add `offline_access`, `openid`, `email` and `profile` from Microsoft Graph.
4. Copy the **Application (client) ID** and set it:

```bash
NUXT_OAUTH_MICROSOFT_CLIENT_ID=00000000-0000-0000-0000-000000000000
NUXT_OAUTH_MICROSOFT_CLIENT_SECRET=   # optional, from Certificates & secrets, for a hosted copy
NUXT_OAUTH_MICROSOFT_TENANT=common    # or your tenant id to allow one organization only
```

The sign-in page then shows **Sign in with Microsoft** for those addresses. The tokens live in the same encrypted cookie a password would, and are renewed on their own; after 90 days without use Microsoft asks to sign in again. Microsoft offers no CalDAV or CardDAV, so those mailboxes are mail only. In the desktop app, put the client id in the brand folder's `app.env`.

## Sign in with Google

Gmail and Google Workspace still take an [app password](https://myaccount.google.com/apppasswords), but with a Google client set up the sign-in page shows **Sign in with Google** instead, and calendars and contacts work too (Google's CalDAV and CardDAV only take OAuth). Workspace domains are recognised by their MX records. Once, in the [Google Cloud console](https://console.cloud.google.com):

1. **APIs & Services → Library**: enable the **CalDAV API** and the **Google Contacts CardDAV API** (Gmail's IMAP and SMTP need nothing enabled).
2. **Google Auth Platform → Audience**: *External*, so personal Gmail and any Workspace account can sign in (*Internal* allows only your own Workspace organization). Then **Publish app**: in *Testing*, Google ends every sign-in after 7 days. Unverified, Google shows a warning screen once per account and allows up to 100 accounts, which is plenty for your own copy.
3. **Data Access → Add or remove scopes**: `https://mail.google.com/`, `.../auth/calendar` and `.../auth/carddav`, plus `openid`, `email` and `profile`.
4. **Clients → Create client**:
   - For a hosted copy or `pnpm dev`: *Web application*, with the redirect URIs `https://your-host/api/oauth/google/callback` and `http://localhost:3000/api/oauth/google/callback`.
   - For the desktop app: *Desktop app*. Google accepts its loopback address (`http://127.0.0.1:51730/api/oauth/google/callback`) without listing it.
5. Copy both values and set them:

```bash
NUXT_OAUTH_GOOGLE_CLIENT_ID=0000000000-xxxxxxxx.apps.googleusercontent.com
NUXT_OAUTH_GOOGLE_CLIENT_SECRET=GOCSPX-xxxxxxxx   # required by Google, even for the desktop app
```

A Workspace admin can block apps Google hasn't verified, or switch IMAP off for the domain: then they need to allow the client id under **Security → Access and data control → API controls**. Without the variables, Gmail signs in with an app password as before. Opening **Server settings** on the sign-in page also lets you type an app password instead.

## JMAP

[JMAP](https://jmap.io) (RFC 8620 and RFC 8621) is a newer mail protocol over HTTPS and JSON. When CitrusMail finds a JMAP server for your address (at `/.well-known/jmap` on the domain or its mail host, or a `_jmap._tcp` SRV record), it signs in over JMAP with just your email and password, and falls back to IMAP if JMAP doesn't take them. The sign-in page says so, with a link to use IMAP instead.

- **Entering it yourself**: choose **JMAP** under **Server settings → Incoming** and type the server in one field: a name (`mail.example.com`, which means `https://mail.example.com/.well-known/jmap`), a URL with a port (`http://127.0.0.1:8080`) or the session URL itself (Fastmail: `https://api.fastmail.com/jmap/session`). A redirect is only followed on the same host, so the password never goes anywhere else.
- **Password or token**: type your password, an app password or an API token. CitrusMail tries it as a password (Basic auth), then as a token (Bearer), and remembers which worked. Fastmail's JMAP takes an API token, made under Settings → Privacy & Security → Manage API tokens. With an app password, Fastmail signs in over IMAP instead.
- **Sending**: when the server offers JMAP submission, mail goes out through it (EmailSubmission) and lands in Sent on its own, so SMTP settings are optional. Otherwise CitrusMail sends over the SMTP server under **Outgoing** and files a copy in Sent.
- **What works**: folders (create, rename, delete), the message list with search and filters, reading, attachments, the original message, read and flagged, move, delete (to Trash, or for good from Trash), drafts, AI search, new-mail notifications, sender allow and block lists, rules, read receipts and delivery reports, and settings that follow you (kept in an unsubscribed **CitrusMail Settings** mailbox, as over IMAP).
- **Subscriptions**: Settings → Subscriptions reads the Inbox's List-Unsubscribe headers over JMAP too.
- **Switching between IMAP and JMAP**: rules and notification folders find their folders by name on the other protocol, so they keep working when an account moves to JMAP, or when one device uses IMAP and another JMAP on the same mailbox.
- **JMAP first, IMAP as the fallback**: a mailbox signed in over IMAP moves to JMAP the next time the app starts, if its server answers JMAP (checked for at most 3 seconds). A mailbox on JMAP whose server stops answering (no answer or a server error, never a wrong password) moves to IMAP, and the app reloads; JMAP is tried again 5 minutes later. Servers you enter yourself under **Server settings** keep the protocol you chose. `CITRUSMAIL_JMAP_DISCOVERY=off` keeps everyone on IMAP.
- **A server that speaks JMAP without saying so**: list its host in `CITRUSMAIL_JMAP_HOSTS` (comma-separated `host`, `host:port`, or `http://host:port` without TLS), and mailboxes on it sign in over JMAP. A pinned `NUXT_MAIL_IMAP_HOST` is checked for JMAP the same way.
- **Not yet over JMAP**: JMAP push. Notifications use the minute-by-minute check.

Tested against [Stalwart](https://stalw.art) 1.1 and 0.11. It is written to the RFCs and should work with [Fastmail](https://www.fastmail.com) and [Cyrus IMAP](https://www.cyrusimap.org) 3.x, but they haven't been tested yet: reports are welcome.

To pin a JMAP server for everyone, set `NUXT_MAIL_JMAP_URL` (or `NUXT_MAIL_JMAP_HOST`), below.

## Lock it to your company's servers (optional)

Set these variables and people only enter an email and a password: the server settings, the connection card on the sign-in page and the calendar and contacts server fields are all hidden. They are read when the server starts, so no rebuild is needed.

| Variable | Example |
| --- | --- |
| `NUXT_MAIL_IMAP_HOST` / `_PORT` / `_SECURITY` | `imap.example.com` / `993` / `tls` |
| `NUXT_MAIL_POP3_HOST` / `_PORT` / `_SECURITY` | use instead of IMAP |
| `NUXT_MAIL_JMAP_URL`, or `NUXT_MAIL_JMAP_HOST` / `_PORT` / `_SECURITY` | `https://mail.example.com/.well-known/jmap`, use instead of IMAP. SMTP is then optional: it's only used if the server can't send |
| `NUXT_MAIL_SMTP_HOST` / `_PORT` / `_SECURITY` | `smtp.example.com` / `465` / `tls` |
| `NUXT_MAIL_CALDAV_URL` | `https://dav.example.com` |
| `NUXT_MAIL_CARDDAV_URL` | `https://dav.example.com` |
| `NUXT_MAIL_ALLOWED_DOMAINS` | `example.com,example.org` |

`SECURITY` is `tls`, `starttls` or `none` (for JMAP, `tls` is https and `none` is http). With `NUXT_MAIL_ALLOWED_DOMAINS` set, those domains' own servers are the only ones people can sign in to.

### Other settings

| Variable | What it does |
| --- | --- |
| `NUXT_APP_SECRET` | **Required.** At least 32 random characters, used to encrypt the session cookie: `openssl rand -base64 32` |
| `NUXT_SESSION_NAME` | The session cookie's name, `citrusmail-session` by default. Give each instance its own when several run on one host, since browsers share cookies across ports |
| `NUXT_MAIL_ALLOW_PRIVATE_HOSTS` | `true` if your mail server is on a private network. Off by default, so the server can't be pointed at internal machines |
| `NUXT_TRUST_PROXY` | `true` behind a reverse proxy, so rate limits see each visitor's address |
| `CITRUSMAIL_JMAP_HOSTS` | Mail hosts that answer JMAP as well as IMAP without publishing `/.well-known/jmap`, e.g. `mail.example.com,http://127.0.0.1:8080`. See [JMAP](#jmap) |
| `CITRUSMAIL_JMAP_DISCOVERY` | `off` to sign in over IMAP even where JMAP is found |
| `NUXT_FAIVELO_URL` | `https://faivelo.com` to let [Faivelo](https://faivelo.com) mailboxes have Faivelo track their opens. Off by default |

## Make it yours

Run your own copy under your own name without forking: everything below is read when the server starts, so a Docker or `.env` change is enough.

| Variable | What it sets |
| --- | --- |
| `NUXT_PUBLIC_BRAND_NAME` | The app's name: sidebar, sign-in page, browser tab |
| `NUXT_PUBLIC_BRAND_BYLINE` | A small line under the name, e.g. `by Acme`, or `none`. CitrusMail's own `by Faivelo` only shows while the name is CitrusMail |
| `NUXT_PUBLIC_BRAND_LOGO` | A square logo image in place of the citrus mark, e.g. `/brand/logo.svg` |
| `NUXT_PUBLIC_BRAND_LOGO_DARK` | The logo for dark mode (optional) |
| `NUXT_PUBLIC_BRAND_FAVICON` | The browser tab icon, e.g. `/brand/favicon.svg` |
| `NUXT_PUBLIC_BRAND_LOGIN_TITLE` | The sign-in page headline |
| `NUXT_PUBLIC_BRAND_LOGIN_SUBTITLE` | The line under it |
| `NUXT_PUBLIC_BRAND_LOGIN_IMAGE` | An image for the sign-in page's right half, or `none` for a single centered column |
| `NUXT_PUBLIC_BRAND_CREDIT`, `NUXT_PUBLIC_BRAND_CREDIT_URL` | Who makes it and their site, shown on the sign-in page, at the bottom of the sidebar and in Settings → About (default: Faivelo). A renamed instance says "Built on CitrusMail, a free, open-source project by Faivelo" until you set your own, or `none` |
| `NUXT_PUBLIC_BRAND_SOURCE` | Where your source code is, linked as "free and open source" in those same places (default: this repository), or `none` |
| `NUXT_PUBLIC_BRAND_LICENSE` | The license named in Settings → About (default: `MIT`), or `none` |
| `NUXT_PUBLIC_CITRUSMAIL_THEME` | Colors, fonts, corners, surfaces and shadows as JSON, e.g. `{"primary":"#7c3aed","radius":"0"}` |
| `NUXT_BRAND_DIR` | The folder served at `/brand/` (default `./brand`) |

Put your images and a `custom.css` in the brand folder (in Docker, mount it at `/app/brand` or set `NUXT_BRAND_DIR`). Files there are read on each request, so they can change without a rebuild. `custom.css` loads after everything else and can restyle anything, the sign-in page included.

The same settings can be baked in with `citrusmail` in `app/app.config.ts`, and each person can still pick an accent, font, text size and corners in Settings → Appearance. See [THEMING.md](THEMING.md) for every theme key and CSS token.

## What CitrusMail stores

CitrusMail has no database. Your password lives only in an encrypted cookie in your browser. Signatures, rules, profile pictures and appearance choices are kept as one small JSON file per account in `.data/citrusmail`. The few secrets the server has to keep between visits (messages waiting to be sent later, AI keys and push subscriptions) are encrypted there with a key made from `NUXT_APP_SECRET` and a random key of its own, so neither the disk nor the environment alone can open them. To keep them somewhere else (Redis, S3, any [unstorage](https://unstorage.unjs.io) driver), change `nitro.storage.citrusmail` in `nuxt.config.ts`.

In Docker, mount a volume at `/app/.data` (or wherever the app runs from). Without one, replacing the container loses settings that aren't synced to the mailbox, scheduled messages and the encryption key, and saved AI keys then have to be entered again.

## Keyboard

Press `?` anywhere in the app to see every shortcut. The main ones are below. Single-key shortcuts can be switched off, all together or one by one, in **Settings → Reading**; arrows, Delete and anything held with `⌘` or `Ctrl` always work.

| Mail | | Calendar | |
| --- | --- | --- | --- |
| `c` | New message | `d` `w` `m` `y` | Day, week, month, year |
| `j` / `k` | Next / previous | `t` | Today |
| `r` / `a` / `f` | Reply / all / forward | `n` | New event |
| `e` / `#` | Archive / delete | `⌘K` | Search events |
| `⌘↵` | Send | `←` / `→` | Previous / next |

## Privacy and security

- Message HTML is sanitized on the server and shown in a sandboxed frame that can't run scripts, with a Content-Security-Policy of its own.
- Remote images are blocked until you choose to show them, so senders can't tell when you open a message.
- Passwords are never written to logs or error messages. The session cookie is encrypted, `HttpOnly`, and lasts a week.
- The server refuses cross-site requests, form posts and oversized bodies, and every route except signing in needs a session.
- It won't connect to private or loopback addresses unless you allow it, and it pins each connection to the address it checked, so DNS can't redirect it.
- Sign-in attempts are rate-limited per address and per mailbox.

Found a security problem? Please report it privately, as described in [SECURITY.md](SECURITY.md), rather than in a public issue.

## Contributing

Issues and pull requests are welcome. Before you open a pull request, run the same checks as CI:

```bash
pnpm install
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run build
```

Keep each pull request to one change, and say in the description what it fixes or adds. For security problems, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## License

The code is [MIT](LICENSE): use it, change it and ship it, commercially or not.

The license covers the code, not the CitrusMail name or the citrus logo. If you give your copy to other people, give it your own name and logo (see [Make it yours](#make-it-yours) and [Build it as your own app](#build-it-as-your-own-app)), so nobody mistakes it for the official CitrusMail. Running it for yourself under the original name is fine.

## Desktop app

CitrusMail runs as a desktop app for Mac, Windows and Linux. The app runs the same server inside itself on a local port, so nothing else needs to be running.

```bash
pnpm desktop               # build, then open the app from source
pnpm desktop:build         # the Mac .dmg and .zip, in dist-desktop/
pnpm desktop:build:win     # a Windows installer
pnpm desktop:build:linux   # an AppImage and a .deb
```

### Build it as your own app

Make a brand folder:

```
my-brand/
  desktop.json   {"productName": "Acme Mail", "appId": "com.acme.mail", "copyright": "Copyright © 2026 Acme"}
  app.env        the same variables as a hosted copy, one per line
  icon.png       1024 × 1024, used for the app icon
  logo.svg       any images app.env points at, served at /brand/
```

A typical `app.env`:

```bash
NUXT_PUBLIC_BRAND_NAME=Acme Mail
NUXT_PUBLIC_BRAND_LOGO=/brand/logo.svg
NUXT_PUBLIC_CITRUSMAIL_THEME={"primary":"#0c50ff"}
NUXT_MAIL_IMAP_HOST=mail.acme.com
NUXT_MAIL_IMAP_PORT=993
NUXT_MAIL_IMAP_SECURITY=tls
NUXT_MAIL_SMTP_HOST=mail.acme.com
NUXT_MAIL_SMTP_PORT=587
NUXT_MAIL_SMTP_SECURITY=starttls
```

Then build with the folder:

```bash
CITRUSMAIL_BRAND_DIR=../my-brand pnpm desktop:build
```

The result is `Acme Mail.app`, with its own icon, its own data folder and your servers set, so people only ever type their email and password. Everything in the brand folder ships inside the app and can be read by anyone who has it, so put only server names there, never a password or key. The app makes its own session secret on first launch, and `NUXT_APP_SECRET` in `app.env` is ignored.

### Releases and updates

Pushing a version tag builds every installer and attaches them to a draft GitHub release (`.github/workflows/release.yml`):

```bash
pnpm version patch       # bumps the version and tags it
git push --follow-tags
```

Publish the draft and installed apps pick the new version up by themselves: the app checks the release feed on launch and every few hours, downloads only what changed, and asks to restart. On a Mac that needs a signed build, so the workflow signs and notarizes from the repository secrets `MAC_CERTIFICATE` (a Developer ID Application certificate as base64), `MAC_CERTIFICATE_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`. A brand sets where its own copies look for updates with `updates` in `desktop.json`, e.g. `{"provider": "generic", "url": "https://downloads.acme.com/mail"}`.

### Signing

Without a certificate the Mac build is ad-hoc signed, and the first time someone opens it they right-click the app and choose Open. To sign and notarize, set `CSC_LINK` (or `CSC_NAME`) and the `APPLE_ID` variables [electron-builder reads](https://www.electron.build/code-signing) before `pnpm desktop:build`.
