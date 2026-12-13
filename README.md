# Live Activity for Omarchy

One bar badge for everything that is live right now: music and video
playback (MPRIS), a microphone in use, a camera in use, and screen
recording. While nothing is running the widget takes no space at all; the
badge appears only while something is active, over fullscreen windows too.

The badge is a pill. Running players contribute their app logos, stacked
overlapping (one per app, playing first) up to `maxPlayerLogos`; any
further apps collapse into an overflow chip (`+2`). Companion browser
tabs each keep their own slot showing the site's logo — a YouTube tab
badges as the YouTube logo. Content artwork (video thumbnails, album
art) is shown in the sheet, never in the pill. Live
microphone/camera/recording add their glyphs to the same pill, after a
divider.

Left-click the badge for the player sheet: the active player in full
(art, state chip, transport, and a sound-wave background driven by
the player's real PipeWire peak levels when its stream can be
matched — desktop apps by name, browser tabs by browser group,
falling back to a decorative animation otherwise), then every other
running player as its own
row with its own transport controls — click a row to follow that player
in the header — plus the apps using the microphone/camera and a stop
button for a recording.

- Left click: popup
- Right click: play/pause the player shown in the sheet (or mute the
  microphone when no media is shown); if that player has no transport
  of its own, the click opens the sheet instead
- Middle click / scroll wheel: next / previous track. Transport never
  acts on a different player than the one shown (see below)

Transport for the shown player is also available over IPC, for keybinds:
`omarchy-shell james0507.activity playPause|next|previous`.

Live capture (microphone, camera, recording) draws in the bar's urgent
color; a paused player shows dimmed.

## Install

This plugin already lives in `~/.config/omarchy/plugins/james0507.activity/`.
Put it on the bar with:

```bash
omarchy plugin enable james0507.activity --section centerBegin
# or, anywhere else:
omarchy bar put james0507.activity --section right
```

To move it later, use `omarchy bar move james0507.activity ...` (see
`omarchy bar --help`). To remove it: `omarchy plugin remove james0507.activity`.

## Settings

Per-widget options in `~/.config/omarchy/shell.json` (settable from the
bar's widget settings):

| Key | Default | Meaning |
|---|---|---|
| `showMedia` | `true` | Badge for MPRIS playback |
| `showPaused` | `true` | Keep the badge for a paused player with a track |
| `showMicrophone` | `true` | Badge while an app holds a mic capture stream |
| `showCamera` | `true` | Badge while an app is linked to a PipeWire camera |
| `showScreenRecording` | `true` | Badge while `omarchy-capture-screenrecording` records |
| `showTrackLabel` | `false` | Show track title/artist beside the badge |
| `maxPlayerLogos` | `3` | App logos stacked in the pill before the overflow count (1–5) |
| `trackBrowserTabs` | `true` | Track companion browser tabs (YouTube/Teams/…) |
| `blockedSites` | `""` | Comma-separated hostnames never tracked (subdomains included; wins over allowed) |
| `allowedSites` | `""` | Comma-separated hostnames; when set, only these websites are tracked |
| `blockedApps` | `""` | Comma-separated app names never tracked (label or icon name; wins over allowed) |
| `allowedApps` | `""` | Comma-separated app names; when set, only these apps are tracked |

Configuration lives in three equivalent places (same underlying
settings): the widget settings UI (right-click the badge), the
Omarchy menu under **Live Activity** (toggles with ✓ state, plus
terminal prompts for the lists), and the CLI —
`omarchy bar set james0507.activity blockedSites "x.com,facebook.com"`.
Filtering happens in the service before anything reaches the badge:
blocked tabs are never listed, counted, or controllable. (The
extension still reports them to the local bridge; they are dropped
on receipt.)

## Status over IPC

```bash
omarchy-shell james0507.activity status     # JSON snapshot of everything live
omarchy-shell james0507.activity refresh    # re-check the recording status
omarchy-shell james0507.activity debug      # selection diagnostics (link groups, picks)
omarchy-shell james0507.activity playPause  # toggle the shown player (see Transport)
omarchy-shell james0507.activity next       # next track on the shown player
omarchy-shell james0507.activity previous   # previous track on the shown player
omarchy-shell james0507.activity moveUp <key>  # move a player/tab one place up in the sheet
```

`playPause`/`next`/`previous` print `ok` when the shown player has a
transport source that handled the action, `unhandled` otherwise — they
never act on a different player. Companion tabs are controlled through
the extension (per tab, see below), so *every* tab gets working
controls, not just the one the browser's single aggregated MPRIS
session happens to follow; a tab whose extension build cannot drive it
stays display-only (disabled controls with a hint, `unhandled` here).

## How detection works

- **Media:** `Quickshell.Services.Mpris` players with track metadata.
  Several can run at once — same app included, each instance is its own
  source. The sheet header follows the playing player (real players
  before the `playerctld` proxy); clicking a player row pins a different
  one, and every row has its own prev/play-next controls. Acting on a
  player (row button, header button, pill shortcut, IPC) also makes it
  the followed pick, and a pick whose player/tab has gone is cleared.
  The sheet order is stable — rows keep the position they first
  appeared at and never reshuffle when something pauses or starts.
  The player list scrolls when it outgrows the sheet; drag a card to
  any position to reorder it (Alt/Ctrl+↑/↓ over IPC `moveUp`/
  `moveDown`/`moveTo` do the same). Keyboard: with the sheet open,
  ↑/↓ move the row cursor, Alt+↑/↓ reorders the card, Enter/Space
  follows the card in the header, Esc closes (click the sheet first
  if keys don't land — focus follows the pointer).
  The pill shows one logo per app (two Chromium instances stack as one
  logo); companion tabs are the exception — each tab keeps its own slot
  with its site logo (artwork/thumbnails live in the sheet).
- **Microphone:** PipeWire capture streams — the same rule as the stock
  `omarchy.microphone` widget, minus its always-visible icon, including
  its "live" rule: an open stream still reads muted in the badge while
  the system default source is muted. A stream that is open but muted
  still badges (dimmed mic glyph), because the app is in a meeting even
  when your mic is muted in it.
- **Camera:** a PipeWire `Video/Source` node linked to a consuming node
  (checked through `Pipewire.linkGroups`). Quickshell leaves video
  stream nodes untyped, so the link target is not required to report
  `isStream`.
- **Screen recording:** `omarchy-capture-screenrecording --status`,
  re-checked every 5 seconds by the single service instance.

Everything dynamic (track titles, app names, device names) is shown as
plain text, length-capped, and the tooltip — the one rich-text sink —
gets it escaped. See `ActivityModel.js` and its tests.

## Browser tabs (optional companion)

Browsers expose a single aggregated MPRIS player per browser process:
two YouTube tabs playing at once arrive as one source, and the badge
logo is the browser's, not the site's. The companion fixes both: a
small extension reports each tab's own media-session state — title,
artist, playing/paused, site favicon (the tab's own logo: YouTube tabs
badge as YouTube), and artwork — and the service lists one player per
tab instead of the browser's aggregated source.

Without the companion nothing changes: browser players badge with
their MPRIS artwork (e.g. a video thumbnail) instead of the browser
logo, and still count as one player per browser.

Works in any Chromium-based browser (Chrome, Chromium, Brave, Edge,
Vivaldi, Opera) — the plugin side is browser-agnostic and tabs from
several browsers merge into one list. Firefox is not supported (it
registers native hosts differently); there the badge falls back to
Firefox's single aggregated MPRIS player.

Install (native-host manifests for Chrome, Chromium, Brave, and Edge
are already written on this machine; re-run anytime with
`bin/install-browser-companion.sh` — it writes a manifest into every
installed Chromium browser's config dir):

1. Open `chrome://extensions` (or your browser's extensions page:
   `brave://extensions`, `edge://extensions`, …) in each browser you
   want tracked
2. Enable **Developer mode**
3. **Load unpacked**, choose
   `~/.config/omarchy/plugins/james0507.activity/browser-extension`
   (extension id `alepngfddfefnmonglodbfljdfgplfgg`)
4. For `file://` pages, also allow file access in the extension's
   details page

How it flows: content script (per tab) → background service worker →
`browser_bridge.py` (native messaging) → `tabs.json` in the state dir →
the service merges tabs over the browser's MPRIS source. Transport
commands flow back the same path in the bridge's reply (see
*Transport* above). Only metadata leaves the page; nothing is sent
over the network by the plugin (favicons/artwork load in the bar image
directly). A tab is only listed once media has actually played in
that page, is visible in the viewport (an opened, paused video —
watch page or article embed — counts), or the site reports
MediaSession metadata, so off-screen poster/thumbnail-only pages
don't badge. Entries expire ~90s after their last report (closed
tabs are removed immediately); a 30s background poll — by message,
which Chrome doesn't timer-throttle — keeps long-hidden tabs (e.g.
a meeting in another window) fresh, and discarded tabs (renderer
frozen by Chrome, e.g. a paused video left in the background) keep
their last-known state via the poll for as long as the tab exists.
Exiting media removes a tab right away instead of waiting for
expiry: leaving a YouTube video page (watch/shorts/live/embed —
background miniplayer playback keeps it listed) and, generally, a
tab whose media disappears stops reporting present:false after a
brief settle.

Thumbnails: for YouTube the extension reports the video id (from
watch/shorts/live URLs) and the bridge derives the fixed unsigned
`i.ytimg.com/vi/<id>/hqdefault.jpg` thumbnail — the signed MediaSession
artwork URL it replaces expires, the unsigned one does not, and the
bridge also rebuilds it from an already-signed artwork URL, so existing
installs get durable thumbnails without reloading the extension. The
sheet rows and header prefer this artwork over the favicon; the pill
itself keeps showing the site logo.

Transport: a tab has no MPRIS player of its own — browsers aggregate
all tabs into one — so tab controls ride the companion instead: the
service queues a command (`browser_bridge.py --command <sessionId>
<action>`), the bridge pushes it over the extension's persistent
native-messaging port (falling back to the reply to the tab's next
report, heartbeat ~2 s), the background worker forwards it to the
tab, and the content script clicks the site's own play/next button
(YouTube) or plays/pauses the tab's media element(s) directly
(Spotify web, Vimeo, X, Reddit, local HTML5 media, …; media queries
pierce shadow DOM) — typically a few hundred
milliseconds end to end. Play tries elements in relevance order
(visible/audible first, so a feed's muted previews don't shadow the
player you're looking at) and falls back to a site Play button.
Next/previous only where the page exposes a button (YouTube next,
Spotify web next/previous); play/pause everywhere the tab has a media
element. Meeting tabs (Teams, Google Meet, Zoom web, Discord, …) get
call controls instead of media transport: microphone (the system
source toggle, reliable in every call) and camera (the extension
clicks the tab's own camera button, when the page exposes one).
Reload the extension after
updating the plugin or tabs stay display-only; reloading no longer
needs tab refreshes (the background worker re-injects the content
script into every open tab, replacing orphaned copies). The content
script also runs in subframes: an embedded player (YouTube/Vimeo/
Twitch iframe on a news, Reddit, or blog page) reports from its frame
and the background worker aggregates it into the tab's single sheet
entry (top frame keeps title/hostname; play state and capabilities
are OR-ed across frames; commands are routed back to each reporting
frame). Subframes only count when they look like real players
(playing, or with MediaSession artwork/artist), so ad iframes don't
create phantom entries. The same generic targeting covers other
social apps as top-level pages (Facebook, Instagram, TikTok,
Bluesky, Reddit's own player): play/pause works wherever the tab has
a media element or a site Play button.
Reported tabs form one pool across
browsers, but each tab carries the browser kind the extension
detected, and tabs replace only *that* browser's aggregated MPRIS
source (older tabs without a kind fall back to title matching). A
browser without the companion — e.g. the Chromium Spotify app window
— keeps its aggregated source listed alongside other browsers' tabs.
The extension must be loaded
separately in each browser profile (a Chromium `--app` window such as
the Spotify web app reports nothing until it is). Uninstall:
`bin/install-browser-companion.sh --uninstall`, then remove the
extension in the browser UI.

## Known limits (v1)

- A camera used by an app that opens `/dev/videoN` directly, bypassing
  PipeWire, is not detected. Adding a `/proc`-fd + inotify helper like
  the community privacy plugins use is the natural v2.
- Screen *sharing* (portal screencast) is not badged; only Omarchy's own
  screen recording is. Camera/microphone use in the same call still is.
- A video player with no MPRIS track metadata (no title/artist) does not
  badge, since there is nothing truthful to show.

## Develop

```bash
node --test tests/
python3 tests/test_browser_bridge.py
omarchy plugin validate ~/.config/omarchy/plugins/james0507.activity
omarchy agent look plugin ~/.config/omarchy/plugins/james0507.activity \
  --set demoPlayers='[{"key":"a","title":"Song","artist":"Artist","appLabel":"Spotify","iconName":"spotify","isPlaying":true,"canGoNext":true,"canGoPrevious":true,"canTogglePlaying":true},{"key":"b","title":"Tab","appLabel":"Chromium","iconName":"chromium","isPlaying":false,"canTogglePlaying":true}]' \
  --set demoMic='{"present":true,"live":true,"apps":["Zoom"]}' \
  --set demoCameraUsers='[{"app":"Google Meet","device":"Integrated Camera (V4L2)"}]' \
  --set demoRecording=true
```

Saving any file under the plugin folder reloads it on the bar — except
`Service.qml`: the keep-loaded service instance is not replaced by hot
reload, so run `omarchy restart shell` after editing it.
