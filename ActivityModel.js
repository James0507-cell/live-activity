// Pure logic for the Live Activity plugin, shared by Service.qml and
// BarWidget.qml and unit-tested under Node (tests/). Everything here works
// on plain values or on node/player-shaped objects with the fields
// Quickshell's PipeWire/MPRIS wrappers expose, so the tests can use fakes.

// Collapse whitespace and control characters, trim, and cap the length.
// Track titles and app names come from other programs, so nothing dynamic
// reaches the bar unsanitized.
function sanitizeText(value, maxLength) {
  var limit = typeof maxLength === "number" && maxLength > 0 ? maxLength : 80
  var text = String(value === undefined || value === null ? "" : value)
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (text.length > limit) text = text.slice(0, limit).trim()
  return text
}

// The bar tooltip renders rich text, so a track title shaped like markup
// (a player can name a file anything) must not reach it raw. Escape the
// markup-significant characters after sanitizing; the popup's own Text
// items use PlainText and need no escaping.
function escapeTooltipText(value) {
  return sanitizeText(value, 160)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

function nodeProps(node) {
  return node && node.ready && node.properties ? node.properties : {}
}

function rawStreamLabel(node) {
  if (!node) return ""
  var p = nodeProps(node)
  return p["application.name"]
    || node.description
    || p["media.name"]
    || p["node.name"]
    || node.name
    || ""
}

function uniqueLabels(labels) {
  var out = []
  var seen = {}
  var list = Array.isArray(labels) ? labels : []
  for (var i = 0; i < list.length; i++) {
    var label = sanitizeText(list[i], 60)
    if (label === "") continue
    var key = label.toLowerCase()
    if (seen[key]) continue
    seen[key] = true
    out.push(label)
  }
  return out
}

function uniqueCameraUsers(users) {
  var out = []
  var seen = {}
  var list = Array.isArray(users) ? users : []
  for (var i = 0; i < list.length; i++) {
    var user = list[i] || {}
    var app = sanitizeText(user.app, 60)
    var device = sanitizeText(user.device, 60)
    var key = (app + "|" + device).toLowerCase()
    if (seen[key]) continue
    seen[key] = true
    out.push({ app: app, device: device })
  }
  return out
}

// --- MPRIS players -------------------------------------------------------

function isProxyPlayer(player) {
  var dbusName = String(player && player.dbusName || "").toLowerCase()
  var desktopEntry = String(player && player.desktopEntry || "").toLowerCase()
  return dbusName.indexOf("playerctld") !== -1 || desktopEntry === "playerctld"
}

function hasTrack(player) {
  return !!(player && (player.trackTitle || player.trackArtist))
}

function playerKey(player) {
  if (!player) return ""
  return String(player.dbusName || player.desktopEntry || player.identity || "")
}

function playerAppLabel(player) {
  if (!player) return ""
  return sanitizeText(player.identity || player.desktopEntry || "", 60)
}

// Which source snapshot the badge follows: the user's explicit pick while
// it plays, then any playing source (real players before the playerctld
// proxy), then the pick again while paused, then any paused source.
// Operates on the plain snapshots in Service.sourcePlayers (key, title,
// artist, isPlaying, isProxy) rather than live player objects, so the
// widget binding only depends on that one array updating.
function selectActiveSourceKey(sources, preferredKey) {
  var list = Array.isArray(sources) ? sources : []
  var preferred = null
  var playing = null
  var playingProxy = null
  var paused = null
  var pausedProxy = null

  for (var i = 0; i < list.length; i++) {
    var source = list[i]
    if (!source || (!source.title && !source.artist)) continue
    if (preferredKey && source.key === preferredKey) preferred = source
    if (source.isPlaying) {
      if (source.isProxy) { if (!playingProxy) playingProxy = source }
      else if (!playing) playing = source
    } else {
      if (source.isProxy) { if (!pausedProxy) pausedProxy = source }
      else if (!paused) paused = source
    }
  }

  if (preferred && preferred.isPlaying) return preferred.key
  if (playing) return playing.key
  if (playingProxy) return playingProxy.key
  if (preferred) return preferred.key
  if (paused) return paused.key
  if (pausedProxy) return pausedProxy.key
  return ""
}

// The badge's logo stack shows one logo per app, even when the same app
// runs several player instances (two browsers, two profiles): keep the
// first snapshot per icon identity, preserving the service's order
// (playing players first), so the stack leads with what is playing.
// Companion tabs are the exception: each tab is distinct content, so a
// tab keeps its own slot (its own thumbnail) instead of collapsing into
// one logo per site.
function uniquePlayerLogos(players) {
  var out = []
  var seen = {}
  var list = Array.isArray(players) ? players : []
  for (var i = 0; i < list.length; i++) {
    var player = list[i]
    if (!player) continue
    var identity = ""
    if (player.isTab === true && player.key)
      identity = "tab|" + sanitizeText(player.key, 80).toLowerCase()
    else
      identity = sanitizeText(player.iconName || player.appLabel || player.key || "", 80).toLowerCase()
    if (identity === "" || seen[identity]) continue
    seen[identity] = true
    out.push(player)
  }
  return out
}

var BROWSER_LABELS = [
  "chromium", "chrome", "google chrome", "firefox", "brave", "edge",
  "microsoft edge", "vivaldi", "opera", "arc", "zen"
]

function isBrowserPlayer(player) {
  if (!player) return false
  if (player.isTab === true) return true
  var identity = String(player.iconName || player.appLabel || player.key || "").toLowerCase()
  for (var i = 0; i < BROWSER_LABELS.length; i++) {
    if (identity.indexOf(BROWSER_LABELS[i]) !== -1) return true
  }
  return false
}

var SITE_LABELS = {
  "youtube.com": "YouTube",
  "music.youtube.com": "YouTube Music",
  "open.spotify.com": "Spotify",
  "soundcloud.com": "SoundCloud",
  "twitch.tv": "Twitch",
  "vimeo.com": "Vimeo",
  "netflix.com": "Netflix",
  "disneyplus.com": "Disney+",
  "hulu.com": "Hulu",
  "plex.tv": "Plex",
  "listen.tidal.com": "Tidal",
  "music.apple.com": "Apple Music",
  "bandcamp.com": "Bandcamp",
  "x.com": "X",
  "twitter.com": "X"
}

function siteLabelForHostname(hostname) {
  var host = sanitizeText(hostname, 80).toLowerCase().replace(/^www\./, "")
  if (host === "") return ""
  if (SITE_LABELS[host]) return SITE_LABELS[host]
  // IP addresses and localhost have no meaningful site label.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host === "localhost") return "Browser"
  var label = host.split(".")[0]
  return label ? label.charAt(0).toUpperCase() + label.slice(1) : host
}

function browserKindOfSource(source) {
  if (!source) return ""
  // Icon name first: Chrome's MPRIS bus name also contains
  // "chromium" (org.mpris.MediaPlayer2.chromium.instance…), so the
  // key must never outrank the distinguishing icon/label.
  var icon = sanitizeText(source.iconName, 80).toLowerCase()
  if (icon === "google-chrome" || icon === "chrome") return "google-chrome"
  if (icon === "chromium") return "chromium"
  var identity = icon + " "
    + String(source.appLabel || "").toLowerCase() + " "
    + String(source.key || "").toLowerCase()
  if (identity.indexOf("brave") !== -1) return "brave"
  if (identity.indexOf("edge") !== -1) return "edge"
  if (identity.indexOf("vivaldi") !== -1) return "vivaldi"
  if (identity.indexOf("opera") !== -1) return "opera"
  if (identity.indexOf("google-chrome") !== -1 || identity.indexOf("google chrome") !== -1) return "google-chrome"
  if (identity.indexOf("chromium") !== -1) return "chromium"
  if (identity.indexOf("chrome") !== -1) return "google-chrome"
  return ""
}

// The player list the badge and sheet show. Browsers expose one MPRIS
// player per browser process no matter how many tabs play, so when the
// browser companion has reported tabs, they replace that browser's
// MPRIS source (one entry per tab) — but ONLY that browser's: a
// browser without the companion (e.g. the Chromium Spotify app) keeps
// its aggregated source, or its music vanishes whenever any other
// browser reports tabs. Tabs carry the browser kind the extension
// detected; tabs from older extensions without it fall back to
// title+artist matching against the source metadata.
function buildDisplayPlayers(sources, tabs) {
  var list = Array.isArray(sources) ? sources : []
  var tabList = Array.isArray(tabs) ? tabs : []
  if (tabList.length === 0) return list.slice()
  var out = []
  for (var j = 0; j < list.length; j++) {
    var source = list[j]
    if (!source || !isBrowserPlayer(source)) { out.push(source); continue }
    var kind = browserKindOfSource(source)
    var covered = false
    if (kind !== "") {
      for (var t = 0; t < tabList.length && !covered; t++) {
        if (tabList[t] && tabList[t].browser === kind) covered = true
      }
    }
    if (!covered) {
      var wantedTitle = normalizeForMatch(source.title)
      var wantedArtist = normalizeForMatch(source.artist)
      for (var u = 0; u < tabList.length && !covered; u++) {
        var tab = tabList[u]
        if (!tab || tab.browser) continue
        if (wantedTitle === "" || normalizeForMatch(tab.title) !== wantedTitle) continue
        var tabArtist = normalizeForMatch(tab.artist)
        if (wantedArtist !== "" && tabArtist !== "" && tabArtist !== wantedArtist) continue
        covered = true
      }
    }
    if (!covered) out.push(source)
  }
  return out.concat(tabList)
}

function trackLabel(media) {
  if (!media) return ""
  var title = sanitizeText(media.title, 80)
  var artist = sanitizeText(media.artist, 60)
  if (title && artist) return title + " \u00b7 " + artist
  return title || artist
}

// --- YouTube thumbnails ----------------------------------------------------
// A YouTube video's thumbnail lives at a fixed unsigned URL derived from
// its 11-character id, so it never expires the way the signed MediaSession
// artwork URL does. The companion reports the id (from the page URL), the
// bridge re-derives it from the artwork path as a fallback, and the
// service rebuilds the unsigned URL here either way.

function isValidYoutubeVideoId(value) {
  return /^[A-Za-z0-9_-]{11}$/.test(String(value || ""))
}

function youtubeVideoIdFromUrl(value) {
  var text = sanitizeText(value, 500)
  if (text === "") return ""
  var patterns = [
    /i\.ytimg\.com\/vi\/([A-Za-z0-9_-]{11})\//,
    /youtube\.com\/watch\?(?:[^#&]*&)*v=([A-Za-z0-9_-]{11})(?:[&#]|$)/,
    /youtube\.com\/(?:shorts|live|embed|v)\/([A-Za-z0-9_-]{11})(?:[/?&#]|$)/,
    /youtu\.be\/([A-Za-z0-9_-]{11})(?:[/?&#]|$)/
  ]
  for (var i = 0; i < patterns.length; i++) {
    var matched = text.match(patterns[i])
    if (matched && isValidYoutubeVideoId(matched[1])) return matched[1]
  }
  return ""
}

function youtubeThumbnailUrl(videoId) {
  var id = sanitizeText(videoId, 20)
  return isValidYoutubeVideoId(id) ? "https://i.ytimg.com/vi/" + id + "/hqdefault.jpg" : ""
}

// The artwork URL a tab should display: the durable unsigned YouTube
// thumbnail when an id is known (explicitly reported or found in the
// artwork path), otherwise the reported artwork as-is.
function youtubeArtworkUrl(videoId, artworkUrl) {
  var id = sanitizeText(videoId, 20)
  if (!isValidYoutubeVideoId(id)) id = youtubeVideoIdFromUrl(artworkUrl)
  if (isValidYoutubeVideoId(id)) return youtubeThumbnailUrl(id)
  return sanitizeText(artworkUrl, 500)
}

// --- transport routing -----------------------------------------------------
// Transport only ever targets the player the sheet is showing. A
// companion tab has its own transport: the extension plays/pauses that
// tab's media element directly (see Service.tabAction), so the tab
// snapshot itself is the transport source and its can* flags say what
// the extension can do. Browsers expose only one aggregated MPRIS
// player for all their tabs, so falling back to it for a tab would
// reliably hit the wrong tab (it follows whichever session the browser
// picked most recently) — it is never used for tabs any more.

function normalizeForMatch(value) {
  return sanitizeText(value, 160).toLowerCase()
    .replace(/\s+-\s+youtube\s*$/, "")
    .replace(/\s+\|\s+youtube\s*$/, "")
    .trim()
}

function findTransportSource(player, sources) {
  if (!player) return null
  // A companion tab is controlled through the extension, per tab, so
  // it is its own transport source regardless of what the browser's
  // single aggregated MPRIS player currently holds.
  if (player.isTab === true) return player
  var list = Array.isArray(sources) ? sources : []
  if (!player.key) return null
  for (var i = 0; i < list.length; i++) {
    if (list[i] && list[i].key === player.key) return list[i]
  }
  return null
}

// --- stable sheet order ------------------------------------------------------
// The sheet list must not reshuffle when a player pauses or starts:
// that made rows jump away from the pointer mid-interaction. Players
// keep the position they first appeared at; the returned `keys` list
// is the remembered order (with gone players pruned and new ones
// appended), and a manual "move up" is just a swap in that list.
function orderedByKeys(list, keys) {
  var players = Array.isArray(list) ? list : []
  var seen = {}
  var order = []
  var remembered = Array.isArray(keys) ? keys : []
  for (var i = 0; i < remembered.length; i++) {
    var key = String(remembered[i] || "")
    if (key === "" || seen[key]) continue
    var alive = false
    for (var j = 0; j < players.length; j++) {
      if (players[j] && players[j].key === key) alive = true
    }
    if (alive) { seen[key] = true; order.push(key) }
  }
  for (var k = 0; k < players.length; k++) {
    var pkey = players[k] && players[k].key ? String(players[k].key) : ""
    if (pkey === "" || seen[pkey]) continue
    seen[pkey] = true
    order.push(pkey)
  }
  var sorted = players.slice()
  sorted.sort(function(a, b) {
    var ai = a && a.key ? order.indexOf(String(a.key)) : -1
    var bi = b && b.key ? order.indexOf(String(b.key)) : -1
    return ai - bi
  })
  return { list: sorted, keys: order }
}

// Move `key` to `index` in a remembered order list (drag-and-drop
// commit and keyboard Alt+arrows). Returns a new list, or null when
// the key is absent or already there; index is clamped into range.
function moveKey(keys, key, index) {
  var list = Array.isArray(keys) ? keys.slice() : []
  var from = list.indexOf(key)
  if (from === -1) return null
  var to = Math.max(0, Math.min(list.length - 1, Math.floor(Number(index) || 0)))
  if (to === from) return null
  list.splice(from, 1)
  list.splice(to, 0, key)
  return list
}

// --- call tabs ---------------------------------------------------------------
// A meeting/call tab gets mic + camera controls in the sheet instead
// of media transport. Detection is by hostname (companion tabs carry
// it; the app label alone — "Teams" — is also what a chat page would
// say), with a title fallback for the common web clients.
var CALL_HOSTS = [
  "teams.microsoft.com", "teams.cloud.microsoft",
  "meet.google.com", "zoom.us", "webex.com",
  "discord.com", "discordapp.com", "8x8.vc"
]

function isCallTab(player) {
  if (!player || player.isTab !== true) return false
  var host = sanitizeText(player.hostname, 80).toLowerCase()
  for (var i = 0; i < CALL_HOSTS.length; i++) {
    var callHost = CALL_HOSTS[i]
    if (host === callHost || host.slice(-(callHost.length + 1)) === "." + callHost) return true
  }
  var title = sanitizeText(player.title, 160).toLowerCase()
  return /\bgoogle meet\b/.test(title)
    || title.indexOf("| microsoft teams") !== -1
    || /\bzoom meeting\b/.test(title)
    || /\bwebex\b/.test(title)
}

// --- PWA window inference ----------------------------------------------------
// A Chromium-table browser running as an app window (the Spotify web
// app, a YouTube PWA, …) exposes ONE aggregated MPRIS player whose
// identity is just "Chromium" — the site it serves is invisible in
// MPRIS metadata. But its window class embeds the site
// (chrome-open.spotify.com__-Default) and the MPRIS bus name suffix
// is the browser process pid (org.mpris.MediaPlayer2.chromium.
// instance146420), which matches the window's pid. That lets the
// service label such a source by its site ("Spotify") and show the
// site's favicon instead of the browser logo.

function instancePidFromKey(key) {
  var matched = String(key || "").match(/instance(\d+)$/)
  return matched ? parseInt(matched[1], 10) : 0
}

function pwaHostnameForWindowClass(cls) {
  var matched = sanitizeText(cls, 200).toLowerCase().match(/^chrome-(.+?)__/)
  if (!matched) return ""
  return normalizeHostname(matched[1])
}

// --- tracking allow/block rules -------------------------------------------
// User-configured privacy lists (widget settings): comma-separated
// hostnames for browser tabs, app names for MPRIS players. Matching
// is forgiving about how the user typed the entry (scheme, path,
// port, leading www./*. are stripped) and case-insensitive. A block
// always wins over an allow; a non-empty allow list means
// allow-only-these.

function parseRuleList(text) {
  var out = []
  var parts = String(text || "").split(",")
  for (var i = 0; i < parts.length; i++) {
    var rule = sanitizeText(parts[i], 200).toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/:\d+$/, "")
      .split("/")[0]
      .replace(/^\*\./, "")
      .replace(/^www\./, "")
      .trim()
    if (rule !== "") out.push(rule)
  }
  return out
}

function normalizeHostname(hostname) {
  return sanitizeText(hostname, 200).toLowerCase()
    .replace(/^https?:\/\//, "")
    .split("/")[0]
    .replace(/:\d+$/, "")
    .replace(/^www\./, "")
    .trim()
}

function hostMatchesRules(hostname, rules) {
  var host = normalizeHostname(hostname)
  if (host === "") return false
  var list = Array.isArray(rules) ? rules : []
  for (var i = 0; i < list.length; i++) {
    var rule = list[i]
    if (host === rule || host.slice(-(rule.length + 1)) === "." + rule) return true
  }
  return false
}

function tabTrackingAllowed(hostname, blockedRules, allowedRules) {
  if (hostMatchesRules(hostname, blockedRules)) return false
  var allowed = Array.isArray(allowedRules) ? allowedRules : []
  if (allowed.length > 0 && !hostMatchesRules(hostname, allowed)) return false
  return true
}

function appTrackingAllowed(snapshot, blockedRules, allowedRules) {
  if (!snapshot) return false
  var names = [
    sanitizeText(snapshot.appLabel, 80).toLowerCase(),
    sanitizeText(snapshot.iconName, 80).toLowerCase()
  ]
  function matches(rules) {
    var list = Array.isArray(rules) ? rules : []
    for (var i = 0; i < list.length; i++) {
      if (names.indexOf(list[i]) !== -1) return true
    }
    return false
  }
  if (matches(blockedRules)) return false
  var allowed = Array.isArray(allowedRules) ? allowedRules : []
  if (allowed.length > 0 && !matches(allowed)) return false
  return true
}

// --- playback stream matching (for real level metering) ----------------------
// A PipeWire playback stream node is a stream sink (Quickshell types
// stream outputs as sinks), optionally confirmed by its media class.
// Matching a header player to its stream node: browser tabs match by
// browser kind (all streams of one browser share identical props —
// application name only — so within a browser the loudest live
// stream is the approximation), desktop players by application name.

function isPlaybackStream(node) {
  if (!node || !node.isStream) return false
  if (node.isSink === true) return true
  var mediaClass = String(node.type || "")
  return mediaClass.indexOf("Stream/Output/Audio") !== -1
    || mediaClass.indexOf("AudioOutStream") !== -1
    || mediaClass.indexOf("Output") !== -1
}

function streamBrowserKind(appName) {
  var name = sanitizeText(appName, 80).toLowerCase()
  if (name.indexOf("brave") !== -1) return "brave"
  if (name.indexOf("edge") !== -1) return "edge"
  if (name.indexOf("vivaldi") !== -1) return "vivaldi"
  if (name.indexOf("opera") !== -1) return "opera"
  if (name.indexOf("chromium") !== -1) return "chromium"
  if (name.indexOf("chrome") !== -1) return "google-chrome"
  return ""
}

function playbackNodeMatchesPlayer(node, player) {
  if (!isPlaybackStream(node) || !player) return false
  var appName = sanitizeText(nodeProps(node)["application.name"], 80).toLowerCase()
  if (appName === "") return false
  if (player.isTab === true) {
    var tabKind = sanitizeText(player.browser, 32).toLowerCase()
    if (tabKind !== "") return streamBrowserKind(appName) === tabKind
    // Legacy tab without a browser kind: any Chromium-family stream.
    return streamBrowserKind(appName) !== ""
  }
  var kind = browserKindOfSource(player)
  if (kind !== "") return streamBrowserKind(appName) === kind
  var labels = [
    sanitizeText(player.appLabel, 80).toLowerCase(),
    sanitizeText(player.iconName, 80).toLowerCase()
  ]
  for (var i = 0; i < labels.length; i++) {
    var label = labels[i]
    if (label === "") continue
    if (appName === label || appName.indexOf(label) !== -1 || label.indexOf(appName) !== -1)
      return true
  }
  return false
}

// --- PipeWire streams ----------------------------------------------------

// A capture stream is a stream node that is not a sink. This mirrors the
// stock omarchy.microphone widget, including counting a stream whose mute
// state is untyped (no audio object) as present.
function isMicCaptureStream(node) {
  return !!(node && node.isStream && node.isSink === false)
}

function micStreamState(node) {
  if (!isMicCaptureStream(node)) return ""
  return node.audio && node.audio.muted ? "muted" : "live"
}

// The badge's "live" is the stock microphone widget's rule: an app holds
// an unmuted capture stream AND the system's default source is not
// muted. A stream can read live while the system source is muted (the
// app then captures silence), and showing both at once contradicts the
// mute button in the same sheet.
function micEffectiveLive(streamLive, systemMuted) {
  return streamLive === true && systemMuted !== true
}

function nodeBlob(node) {
  return String([
    node && node.type, node && node.name, node && node.description,
    node && node.nickname
  ].join(" ")).toLowerCase()
}

// A camera source is a non-stream video device node. Quickshell exposes
// media.class as node.type (an enum name on some versions, a numeric enum
// on others), so the name/description is checked as a fallback. Screen
// capture sources are excluded: they are not cameras.
function isVideoSourceNode(node) {
  if (!node || node.isStream || node.isSink === true) return false
  var blob = nodeBlob(node)
  if (blob.indexOf("screencast") !== -1) return false
  var type = String(node.type || "")
  if (type.indexOf("Video/Source") !== -1 || type.indexOf("VideoSource") !== -1) return true
  return blob.indexOf("v4l2") !== -1
    || blob.indexOf("camera") !== -1
    || blob.indexOf("webcam") !== -1
}

// A camera is in use when a video source node is linked to a consuming
// node. The consumer cannot be required to have isStream: Quickshell only
// types exact media classes, so a video stream node arrives untyped
// (isStream false, no type) even while it is actively capturing —
// verified live against a GStreamer pipewiresrc stream. A linkGroup
// target that is not a sink is a consumer by construction.
function isCameraLink(source, target) {
  return isVideoSourceNode(source)
    && !!(target && target !== source && target.isSink !== true)
}

if (typeof module !== "undefined") {
  module.exports = {
    sanitizeText: sanitizeText,
    escapeTooltipText: escapeTooltipText,
    nodeProps: nodeProps,
    rawStreamLabel: rawStreamLabel,
    uniqueLabels: uniqueLabels,
    uniqueCameraUsers: uniqueCameraUsers,
    isProxyPlayer: isProxyPlayer,
    hasTrack: hasTrack,
    playerKey: playerKey,
    playerAppLabel: playerAppLabel,
    selectActiveSourceKey: selectActiveSourceKey,
    uniquePlayerLogos: uniquePlayerLogos,
    isBrowserPlayer: isBrowserPlayer,
    browserKindOfSource: browserKindOfSource,
    siteLabelForHostname: siteLabelForHostname,
    buildDisplayPlayers: buildDisplayPlayers,
    trackLabel: trackLabel,
    isValidYoutubeVideoId: isValidYoutubeVideoId,
    youtubeVideoIdFromUrl: youtubeVideoIdFromUrl,
    youtubeThumbnailUrl: youtubeThumbnailUrl,
    youtubeArtworkUrl: youtubeArtworkUrl,
    normalizeForMatch: normalizeForMatch,
    findTransportSource: findTransportSource,
    orderedByKeys: orderedByKeys,
    moveKey: moveKey,
    isCallTab: isCallTab,
    parseRuleList: parseRuleList,
    normalizeHostname: normalizeHostname,
    hostMatchesRules: hostMatchesRules,
    tabTrackingAllowed: tabTrackingAllowed,
    appTrackingAllowed: appTrackingAllowed,
    instancePidFromKey: instancePidFromKey,
    pwaHostnameForWindowClass: pwaHostnameForWindowClass,
    isPlaybackStream: isPlaybackStream,
    streamBrowserKind: streamBrowserKind,
    playbackNodeMatchesPlayer: playbackNodeMatchesPlayer,
    isMicCaptureStream: isMicCaptureStream,
    micStreamState: micStreamState,
    micEffectiveLive: micEffectiveLive,
    isVideoSourceNode: isVideoSourceNode,
    isCameraLink: isCameraLink
  }
}
