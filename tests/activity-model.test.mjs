import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const M = require("../ActivityModel.js")

const source = (over) => Object.assign({
  key: "org.mpris.MediaPlayer2.spotify",
  title: "Song",
  artist: "Artist",
  isPlaying: false,
  isProxy: false
}, over || {})

test("selectActiveSourceKey prefers the playing pick, then any playing source", () => {
  const a = source({ key: "a" })
  const b = source({ key: "b", isPlaying: true })
  assert.equal(M.selectActiveSourceKey([a, b], ""), "b")
  assert.equal(M.selectActiveSourceKey([a, b], "a"), "b")
  const aPlaying = source({ key: "a", isPlaying: true })
  assert.equal(M.selectActiveSourceKey([aPlaying, b], "a"), "a")
})

test("selectActiveSourceKey falls back through proxy and paused sources", () => {
  const paused = source({ key: "a" })
  const proxy = source({ key: "org.mpris.MediaPlayer2.playerctld", isPlaying: true, isProxy: true })
  assert.equal(M.selectActiveSourceKey([paused, proxy], ""), proxy.key)
  assert.equal(M.selectActiveSourceKey([paused], ""), "a")
  assert.equal(M.selectActiveSourceKey([paused], "a"), "a")
})

test("selectActiveSourceKey ignores sources without a track", () => {
  const idle = source({ title: "", artist: "", isPlaying: true })
  assert.equal(M.selectActiveSourceKey([idle], ""), "")
  assert.equal(M.selectActiveSourceKey([], ""), "")
  assert.equal(M.selectActiveSourceKey(null, ""), "")
})

test("hasTrack reads live player metadata fields", () => {
  assert.equal(M.hasTrack({ trackTitle: "Song" }), true)
  assert.equal(M.hasTrack({ trackTitle: "", trackArtist: "" }), false)
  assert.equal(M.hasTrack(null), false)
})

test("mic stream classification mirrors the stock microphone widget", () => {
  const live = { isStream: true, isSink: false, audio: { muted: false } }
  const muted = { isStream: true, isSink: false, audio: { muted: true } }
  const untyped = { isStream: true, isSink: false }
  const playback = { isStream: true, isSink: true, audio: { muted: false } }
  const device = { isStream: false, isSink: false, audio: { muted: false } }
  assert.equal(M.micStreamState(live), "live")
  assert.equal(M.micStreamState(muted), "muted")
  assert.equal(M.micStreamState(untyped), "live")
  assert.equal(M.micStreamState(playback), "")
  assert.equal(M.micStreamState(device), "")
})

test("camera links need a video source linked to a stream", () => {
  const camera = { isStream: false, isSink: false, type: "Video/Source", name: "v4l2_input.pci", description: "Integrated Camera (V4L2)" }
  const appStream = { isStream: true, isSink: false }
  const audioSource = { isStream: false, isSink: false, type: "Audio/Source", name: "alsa_input", description: "Built-in Audio" }
  const screencast = { isStream: false, isSink: false, type: "Video/Source", name: "screencast", description: "ScreenCast" }
  assert.equal(M.isCameraLink(camera, appStream), true)
  assert.equal(M.isCameraLink(audioSource, appStream), false)
  assert.equal(M.isCameraLink(screencast, appStream), false)
  assert.equal(M.isCameraLink(camera, camera), false)
  assert.equal(M.isCameraLink(null, appStream), false)
  // Quickshell leaves video stream nodes untyped (isStream false, no
  // type) while they capture; the link target still counts as consumer.
  const untypedStream = { isStream: false, isSink: false, name: "gst-launch-1.0" }
  assert.equal(M.isCameraLink(camera, untypedStream), true)
  const sinkTarget = { isStream: true, isSink: true }
  assert.equal(M.isCameraLink(camera, sinkTarget), false)
})

test("camera source fallback works without a media.class type string", () => {
  const camera = { isStream: false, name: "v4l2_input.usb", description: "USB Camera" }
  assert.equal(M.isVideoSourceNode(camera), true)
  const mic = { isStream: false, name: "alsa_input", description: "Internal Microphone" }
  assert.equal(M.isVideoSourceNode(mic), false)
})

test("sanitizeText collapses whitespace and caps length", () => {
  assert.equal(M.sanitizeText("  a\n b\t c  "), "a b c")
  assert.equal(M.sanitizeText("x".repeat(100), 10), "x".repeat(10))
  assert.equal(M.sanitizeText(null), "")
  assert.equal(M.sanitizeText(undefined), "")
})

test("escapeTooltipText neutralizes markup-shaped track titles", () => {
  const evil = '<img src="https://example.invalid/tracker"> & friends'
  const escaped = M.escapeTooltipText("Playing: " + evil)
  assert.equal(escaped.includes("<img"), false)
  assert.equal(escaped.includes('src="'), false)
  assert.match(escaped, /&lt;img/)
  assert.match(escaped, /&amp; friends/)
})

test("uniqueLabels and uniqueCameraUsers dedupe case-insensitively", () => {
  assert.deepEqual(M.uniqueLabels([" Zoom ", "zoom", "", "Meet"]), ["Zoom", "Meet"])
  assert.deepEqual(
    M.uniqueCameraUsers([
      { app: "Meet", device: "Integrated Camera" },
      { app: "meet", device: "integrated camera" },
      { app: "Zoom", device: "Integrated Camera" }
    ]),
    [
      { app: "Meet", device: "Integrated Camera" },
      { app: "Zoom", device: "Integrated Camera" }
    ])
})

test("uniquePlayerLogos dedupes same-app instances, keeps order", () => {
  const players = [
    { key: "a1", iconName: "chromium", appLabel: "Chromium", isPlaying: true },
    { key: "b1", iconName: "spotify", appLabel: "Spotify", isPlaying: true },
    { key: "a2", iconName: "Chromium", appLabel: "Chromium", isPlaying: false },
    { key: "c1", iconName: "", appLabel: "mpv", isPlaying: false },
    { key: "c2", iconName: "", appLabel: "MPV", isPlaying: false }
  ]
  const logos = M.uniquePlayerLogos(players)
  assert.deepEqual(logos.map(p => p.key), ["a1", "b1", "c1"])
  assert.deepEqual(M.uniquePlayerLogos([]), [])
  assert.deepEqual(M.uniquePlayerLogos(null), [])
})

test("isBrowserPlayer matches browser apps and companion tabs", () => {
  assert.equal(M.isBrowserPlayer({ appLabel: "Chromium", iconName: "chromium" }), true)
  assert.equal(M.isBrowserPlayer({ appLabel: "Chrome", iconName: "google-chrome" }), true)
  assert.equal(M.isBrowserPlayer({ appLabel: "Firefox" }), true)
  assert.equal(M.isBrowserPlayer({ appLabel: "Spotify", iconName: "spotify" }), false)
  assert.equal(M.isBrowserPlayer({ isTab: true, appLabel: "YouTube" }), true)
  assert.equal(M.isBrowserPlayer(null), false)
})

test("siteLabelForHostname maps known sites and prettifies the rest", () => {
  assert.equal(M.siteLabelForHostname("www.youtube.com"), "YouTube")
  assert.equal(M.siteLabelForHostname("music.youtube.com"), "YouTube Music")
  assert.equal(M.siteLabelForHostname("open.spotify.com"), "Spotify")
  assert.equal(M.siteLabelForHostname("www.example-radio.fm"), "Example-radio")
  assert.equal(M.siteLabelForHostname(""), "")
  assert.equal(M.siteLabelForHostname("127.0.0.1"), "Browser")
  assert.equal(M.siteLabelForHostname("localhost"), "Browser")
})

test("buildDisplayPlayers swaps browser MPRIS sources for companion tabs", () => {
  const chrome = { key: "c1", appLabel: "Chrome", iconName: "google-chrome", title: "One Tab" }
  const spotify = { key: "s1", appLabel: "Spotify", iconName: "spotify", title: "Song" }
  const tabs = [
    { key: "tab:1", isTab: true, appLabel: "YouTube", title: "Video A" },
    { key: "tab:2", isTab: true, appLabel: "YouTube", title: "Video B" }
  ]
  // Legacy tabs (no browser kind) with no title match to the Chrome
  // source: the source is kept alongside the tabs, not dropped.
  assert.deepEqual(M.buildDisplayPlayers([chrome, spotify], tabs).map(p => p.key),
    ["c1", "s1", "tab:1", "tab:2"])
  // No tabs reported: MPRIS list passes through untouched.
  assert.deepEqual(M.buildDisplayPlayers([chrome, spotify], []).map(p => p.key),
    ["c1", "s1"])
  // Tabs with no browser MPRIS source at all (e.g. only a Teams
  // meeting open) still list on their own.
  assert.deepEqual(M.buildDisplayPlayers([spotify], tabs).map(p => p.key),
    ["s1", "tab:1", "tab:2"])
  assert.deepEqual(M.buildDisplayPlayers([], tabs).map(p => p.key), ["tab:1", "tab:2"])
})

test("buildDisplayPlayers replaces only the matching browser's source", () => {
  const chromium = { key: "ch1", appLabel: "Chromium", iconName: "chromium", title: "Spotify Song", artist: "Artist" }
  const chrome = { key: "c1", appLabel: "Chrome", iconName: "google-chrome", title: "Video A", artist: "" }
  const chromeTabs = [
    { key: "tab:1", isTab: true, appLabel: "YouTube", title: "Video A", browser: "google-chrome" }
  ]
  // Chrome tabs replace the Chrome source; the Chromium (Spotify app)
  // source survives because no Chromium tabs were reported.
  assert.deepEqual(M.buildDisplayPlayers([chromium, chrome], chromeTabs).map(p => p.key),
    ["ch1", "tab:1"])
  // Legacy tab without browser kind: title match still replaces.
  const legacy = [{ key: "tab:9", isTab: true, title: "Video A", artist: "" }]
  assert.deepEqual(M.buildDisplayPlayers([chrome], legacy).map(p => p.key), ["tab:9"])
  // Firefox has no companion kind: its aggregated source is never
  // replaced by another browser's tabs.
  const firefox = { key: "f1", appLabel: "Firefox", iconName: "firefox", title: "Video A" }
  assert.deepEqual(M.buildDisplayPlayers([firefox], chromeTabs).map(p => p.key),
    ["f1", "tab:1"])
  assert.equal(M.browserKindOfSource(chrome), "google-chrome")
  assert.equal(M.browserKindOfSource(chromium), "chromium")
  // Regression: Chrome's bus name contains "chromium" — the icon
  // name must win or Chrome's source is misclassified and duplicated.
  assert.equal(M.browserKindOfSource({
    appLabel: "Chrome", iconName: "google-chrome",
    key: "org.mpris.MediaPlayer2.chromium.instance83976"
  }), "google-chrome")
  assert.deepEqual(M.buildDisplayPlayers([{
    key: "org.mpris.MediaPlayer2.chromium.instance83976",
    appLabel: "Chrome", iconName: "google-chrome", title: "Aggregated Title"
  }], chromeTabs).map(p => p.key), ["tab:1"])
  assert.equal(M.browserKindOfSource(firefox), "")
  assert.equal(M.browserKindOfSource({ appLabel: "Brave", iconName: "brave-browser" }), "brave")
})

test("trackLabel joins title and artist, sanitized", () => {
  assert.equal(M.trackLabel({ title: "Song", artist: "Artist" }), "Song · Artist")
  assert.equal(M.trackLabel({ title: "Song", artist: "" }), "Song")
  assert.equal(M.trackLabel({ title: "", artist: "Artist" }), "Artist")
  assert.equal(M.trackLabel(null), "")
})

test("uniquePlayerLogos keeps one slot per companion tab", () => {
  const players = [
    { key: "tab:1", isTab: true, appLabel: "YouTube", iconName: "", title: "One" },
    { key: "tab:2", isTab: true, appLabel: "YouTube", iconName: "", title: "Two" },
    { key: "tab:1", isTab: true, appLabel: "YouTube", iconName: "", title: "One" },
    { key: "s1", iconName: "spotify", appLabel: "Spotify", title: "Song" }
  ]
  assert.deepEqual(M.uniquePlayerLogos(players).map(p => p.key), ["tab:1", "tab:2", "s1"])
})

test("youtubeVideoIdFromUrl reads watch, shorts, live, music and ytimg URLs", () => {
  assert.equal(M.youtubeVideoIdFromUrl("https://www.youtube.com/watch?v=ply7V4MUGlk"), "ply7V4MUGlk")
  assert.equal(M.youtubeVideoIdFromUrl("https://music.youtube.com/watch?v=_YavgYvMMOY&feature=share"), "_YavgYvMMOY")
  assert.equal(M.youtubeVideoIdFromUrl("https://www.youtube.com/shorts/dQw4w9WgXcQ"), "dQw4w9WgXcQ")
  assert.equal(M.youtubeVideoIdFromUrl("https://www.youtube.com/live/dQw4w9WgXcQ?si=x"), "dQw4w9WgXcQ")
  assert.equal(M.youtubeVideoIdFromUrl("https://youtu.be/dQw4w9WgXcQ?t=42"), "dQw4w9WgXcQ")
  assert.equal(M.youtubeVideoIdFromUrl("https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg?sqp=-oaymw"), "ply7V4MUGlk")
  assert.equal(M.youtubeVideoIdFromUrl("https://example.com/watch?v=dQw4w9WgXcQ"), "")
  assert.equal(M.youtubeVideoIdFromUrl("https://www.youtube.com/watch?v=tooshort"), "")
  assert.equal(M.youtubeVideoIdFromUrl(""), "")
  assert.equal(M.youtubeThumbnailUrl("ply7V4MUGlk"), "https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg")
  assert.equal(M.youtubeThumbnailUrl("nope"), "")
})

test("youtubeArtworkUrl rebuilds the unsigned thumbnail from signed artwork", () => {
  const signed = "https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg?sqp=-oaymwEnCNAC&rs=AOn4CLC"
  assert.equal(M.youtubeArtworkUrl("", signed), "https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg")
  assert.equal(M.youtubeArtworkUrl("_YavgYvMMOY", ""), "https://i.ytimg.com/vi/_YavgYvMMOY/hqdefault.jpg")
  assert.equal(M.youtubeArtworkUrl("", "https://example.com/cover.jpg"), "https://example.com/cover.jpg")
})

test("findTransportSource routes a tab to itself, never to the aggregated browser player", () => {
  const tab = { key: "tab:1", isTab: true, title: "Teams Meeting", artist: "", appLabel: "Teams" }
  const browser = { key: "org.mpris.MediaPlayer2.chromium.instance1", appLabel: "Chrome", iconName: "google-chrome", title: "Some Other Video", artist: "Channel", isPlaying: false, isProxy: false }
  // The extension controls the tab directly, even when the browser's
  // single MPRIS session holds a different tab's content.
  assert.equal(M.findTransportSource(tab, [browser]), tab)
  assert.equal(M.findTransportSource(tab, []), tab)
  const matchingBrowser = Object.assign({}, browser, { title: "Teams Meeting", isPlaying: true })
  assert.equal(M.findTransportSource(tab, [matchingBrowser]), tab)
})

test("findTransportSource returns a non-tab player by its own key only", () => {
  const snapshot = { key: "s1", appLabel: "Spotify", iconName: "spotify", title: "Song" }
  assert.equal(M.findTransportSource(snapshot, [snapshot]), snapshot)
  assert.equal(M.findTransportSource(snapshot, []), null)
  assert.equal(M.findTransportSource(null, [snapshot]), null)
})

test("micEffectiveLive requires an unmuted stream and an unmuted system source", () => {
  assert.equal(M.micEffectiveLive(true, false), true)
  assert.equal(M.micEffectiveLive(true, true), false)
  assert.equal(M.micEffectiveLive(false, false), false)
  assert.equal(M.micEffectiveLive(true, undefined), true)
})

test("orderedByKeys keeps first-seen order regardless of input shuffle", () => {
  const a = { key: "a" }, b = { key: "b" }, c = { key: "c" }
  const first = M.orderedByKeys([a, b, c], [])
  assert.deepEqual(first.list.map(p => p.key), ["a", "b", "c"])
  // Input arrives reshuffled (e.g. playing-first sort after a pause):
  // the remembered order wins, so rows stop jumping around.
  const second = M.orderedByKeys([b, c, a], first.keys)
  assert.deepEqual(second.list.map(p => p.key), ["a", "b", "c"])
  // New players append; gone players are pruned from the memory.
  const third = M.orderedByKeys([c, a, { key: "d" }], second.keys)
  assert.deepEqual(third.list.map(p => p.key), ["a", "c", "d"])
  assert.deepEqual(third.keys, ["a", "c", "d"])
  // A manual move-up is a swap in the remembered keys.
  const swapped = third.keys.slice()
  const idx = swapped.indexOf("d")
  const tmp = swapped[idx - 1]; swapped[idx - 1] = swapped[idx]; swapped[idx] = tmp
  const fourth = M.orderedByKeys([a, c, { key: "d" }], swapped)
  assert.deepEqual(fourth.list.map(p => p.key), ["a", "d", "c"])
})

test("moveKey reorders by key with clamping", () => {
  assert.deepEqual(M.moveKey(["a", "b", "c"], "c", 0), ["c", "a", "b"])
  assert.deepEqual(M.moveKey(["a", "b", "c"], "a", 2), ["b", "c", "a"])
  assert.deepEqual(M.moveKey(["a", "b", "c"], "a", 99), ["b", "c", "a"])
  assert.deepEqual(M.moveKey(["a", "b", "c"], "c", -5), ["c", "a", "b"])
  assert.equal(M.moveKey(["a", "b", "c"], "b", 1), null)
  assert.equal(M.moveKey(["a", "b", "c"], "missing", 0), null)
  assert.equal(M.moveKey([], "a", 0), null)
})

test("isCallTab matches meeting hosts and titles, not other tabs", () => {
  const tab = (over) => Object.assign({ key: "tab:1", isTab: true, title: "Meeting", hostname: "" }, over || {})
  assert.equal(M.isCallTab(tab({ hostname: "teams.cloud.microsoft" })), true)
  assert.equal(M.isCallTab(tab({ hostname: "meet.google.com" })), true)
  assert.equal(M.isCallTab(tab({ hostname: "app.zoom.us" })), true)
  assert.equal(M.isCallTab(tab({ hostname: "www.youtube.com" })), false)
  assert.equal(M.isCallTab(tab({ hostname: "notmeet.google.com.evil.example" })), false)
  assert.equal(M.isCallTab(tab({ title: "Monthly | Microsoft Teams" })), true)
  assert.equal(M.isCallTab(tab({ title: "Google Meet" })), true)
  assert.equal(M.isCallTab(tab({ title: "Watching a video about webex" })), true)
  assert.equal(M.isCallTab({ key: "zoom", isTab: false, hostname: "zoom.us", title: "Zoom" }), false)
  assert.equal(M.isCallTab(tab({ hostname: "x.com", title: "Home / X" })), false)
  assert.equal(M.isCallTab(null), false)
})

test("parseRuleList normalizes forgiving user input", () => {
  assert.deepEqual(M.parseRuleList(" YouTube.com , https://x.com/path, *.twitch.tv:8080, ,"),
    ["youtube.com", "x.com", "twitch.tv"])
  assert.deepEqual(M.parseRuleList(""), [])
  assert.deepEqual(M.parseRuleList(null), [])
})

test("tabTrackingAllowed blocks subdomains, block wins over allow", () => {
  assert.equal(M.tabTrackingAllowed("www.youtube.com", ["youtube.com"], []), false)
  assert.equal(M.tabTrackingAllowed("music.youtube.com", ["youtube.com"], []), false)
  assert.equal(M.tabTrackingAllowed("youtube.com", ["youtube.com"], ["youtube.com"]), false)
  assert.equal(M.tabTrackingAllowed("x.com", [], ["youtube.com"]), false)
  assert.equal(M.tabTrackingAllowed("www.youtube.com", [], ["youtube.com"]), true)
  assert.equal(M.tabTrackingAllowed("teams.cloud.microsoft", [], []), true)
  assert.equal(M.tabTrackingAllowed("", ["youtube.com"], []), true)
})

test("appTrackingAllowed matches label or icon name exactly", () => {
  const chrome = { appLabel: "Chrome", iconName: "google-chrome" }
  const spotify = { appLabel: "Spotify", iconName: "spotify" }
  assert.equal(M.appTrackingAllowed(chrome, ["chrome"], []), false)
  assert.equal(M.appTrackingAllowed(chrome, ["google-chrome"], []), false)
  assert.equal(M.appTrackingAllowed(spotify, ["chrome"], []), true)
  assert.equal(M.appTrackingAllowed(spotify, [], ["chrome"]), false)
  assert.equal(M.appTrackingAllowed(spotify, [], ["spotify"]), true)
  assert.equal(M.appTrackingAllowed(spotify, ["spotify"], ["spotify"]), false)
  assert.equal(M.appTrackingAllowed(null, [], []), false)
})

test("pwaHostnameForWindowClass and instancePidFromKey identify app windows", () => {
  assert.equal(M.pwaHostnameForWindowClass("chrome-open.spotify.com__-Default"), "open.spotify.com")
  assert.equal(M.pwaHostnameForWindowClass("chrome-www.youtube.com__-Default"), "youtube.com")
  assert.equal(M.pwaHostnameForWindowClass("google-chrome"), "")
  assert.equal(M.pwaHostnameForWindowClass("firefox"), "")
  assert.equal(M.instancePidFromKey("org.mpris.MediaPlayer2.chromium.instance146420"), 146420)
  assert.equal(M.instancePidFromKey("org.mpris.MediaPlayer2.spotify"), 0)
  assert.equal(M.instancePidFromKey(""), 0)
})

test("playbackNodeMatchesPlayer aligns streams to players by browser kind / app name", () => {
  const stream = (appName, over) => Object.assign({
    isStream: true, isSink: true, type: "21", ready: true,
    properties: { "application.name": appName }
  }, over || {})
  const chromeTab = { key: "tab:1", isTab: true, browser: "google-chrome", appLabel: "YouTube" }
  const legacyTab = { key: "tab:2", isTab: true, appLabel: "YouTube" }
  const spotifyPwa = { key: "org.mpris.MediaPlayer2.chromium.instance146420", appLabel: "Spotify", iconName: "chromium" }
  const spotifyNative = { key: "org.mpris.MediaPlayer2.spotify", appLabel: "Spotify", iconName: "spotify" }
  assert.equal(M.playbackNodeMatchesPlayer(stream("Google Chrome"), chromeTab), true)
  assert.equal(M.playbackNodeMatchesPlayer(stream("Chromium"), chromeTab), false)
  assert.equal(M.playbackNodeMatchesPlayer(stream("Chromium"), legacyTab), true)
  assert.equal(M.playbackNodeMatchesPlayer(stream("Chromium"), spotifyPwa), true)
  assert.equal(M.playbackNodeMatchesPlayer(stream("Spotify"), spotifyNative), true)
  assert.equal(M.playbackNodeMatchesPlayer(stream("Google Chrome"), spotifyNative), false)
  assert.equal(M.playbackNodeMatchesPlayer(stream("mpv"), { appLabel: "mpv", iconName: "mpv" }), true)
  assert.equal(M.playbackNodeMatchesPlayer({ isStream: true, isSink: false, ready: true, properties: { "application.name": "Spotify" } }, spotifyNative), false)
  assert.equal(M.streamBrowserKind("Google Chrome"), "google-chrome")
  assert.equal(M.streamBrowserKind("Chromium"), "chromium")
  assert.equal(M.streamBrowserKind("Firefox"), "")
})

test("rawStreamLabel prefers the application name property", () => {
  const node = {
    ready: true,
    properties: { "application.name": "Firefox" },
    description: "Audio Stream",
    name: "node.name"
  }
  assert.equal(M.rawStreamLabel(node), "Firefox")
  const unbound = { ready: false, properties: { "application.name": "Firefox" }, name: "fallback" }
  assert.equal(M.rawStreamLabel(unbound), "fallback")
})
