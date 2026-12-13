import QtQuick
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Services.Mpris
import Quickshell.Services.Pipewire
import qs.Commons
import "ActivityModel.js" as ActivityModel

// Headless half of Live Activity: one reactive snapshot of everything the
// badge can show, shared by every monitor's bar widget. No polling except
// the screen-recording status check (there is no reactive API for it; the
// stock indicator asks the same script on refresh).
Item {
  id: root

  property var shell: null
  property string preferredPlayerKey: ""
  property bool recording: false

  // Tracking allow/block configuration, bound from the widget's
  // settings by BarWidget (services receive no settings injection).
  // Comma-separated text exactly as the user typed it; parsed by
  // ActivityModel at filter time.
  property bool trackTabsEnabled: true
  property string blockedSitesText: ""
  property string allowedSitesText: ""
  property string blockedAppsText: ""
  property string allowedAppsText: ""

  onTrackTabsEnabledChanged: applyTabsText(tabsFile.text())
  onBlockedSitesTextChanged: applyTabsText(tabsFile.text())
  onAllowedSitesTextChanged: applyTabsText(tabsFile.text())

  readonly property var players: Mpris.players ? Mpris.players.values : []
  readonly property var nodes: Pipewire.nodes ? Pipewire.nodes.values : []
  readonly property var linkGroups: Pipewire.linkGroups ? Pipewire.linkGroups.values : []
  readonly property var hyprToplevels: Hyprland.toplevels ? Hyprland.toplevels.values : []

  // --- media (MPRIS) ---

  // Hostname of the PWA window owned by `pid`, if any (its window
  // class embeds the site, e.g. chrome-open.spotify.com__-Default).
  function pwaHostnameForPid(pid) {
    if (!pid) return ""
    var windows = hyprToplevels || []
    for (var i = 0; i < windows.length; i++) {
      var top = windows[i]
      if (!top) continue
      var ipc = top.lastIpcObject || {}
      if (Number(ipc.pid) !== pid) continue
      var host = ActivityModel.pwaHostnameForWindowClass(top.appId || ipc.class || "")
      if (host !== "") return host
    }
    return ""
  }

  function snapshotPlayer(player) {
    if (!player) return null
    var snap = {
      key: ActivityModel.playerKey(player),
      title: ActivityModel.sanitizeText(player.trackTitle, 80),
      artist: ActivityModel.sanitizeText(player.trackArtist, 60),
      album: ActivityModel.sanitizeText(player.trackAlbum, 60),
      appLabel: ActivityModel.playerAppLabel(player),
      iconName: ActivityModel.sanitizeText(player.desktopEntry || "", 80),
      artUrl: String(player.trackArtUrl || ""),
      isPlaying: !!player.isPlaying,
      isProxy: ActivityModel.isProxyPlayer(player),
      canPlay: !!player.canPlay,
      canPause: !!player.canPause,
      canTogglePlaying: !!player.canTogglePlaying,
      canGoNext: !!player.canGoNext,
      canGoPrevious: !!player.canGoPrevious
    }
    // Browser app windows (Spotify web app etc.) aggregate into the
    // browser's MPRIS identity ("Chromium"); relabel by site via the
    // window whose pid matches the MPRIS instance suffix, and badge
    // with the site's favicon. iconName stays the browser's so source
    // classification/deduping are unaffected.
    if (ActivityModel.isBrowserPlayer(snap)) {
      var pid = ActivityModel.instancePidFromKey(snap.key)
      var host = pid ? pwaHostnameForPid(pid) : ""
      if (host !== "") {
        snap.appLabel = ActivityModel.siteLabelForHostname(host) || snap.appLabel
        snap.iconUrl = "https://" + host + "/favicon.ico"
      }
    }
    return snap
  }

  function buildSourcePlayers() {
    var blockedApps = ActivityModel.parseRuleList(blockedAppsText)
    var allowedApps = ActivityModel.parseRuleList(allowedAppsText)
    var list = []
    for (var i = 0; i < players.length; i++) {
      if (!ActivityModel.hasTrack(players[i])) continue
      var snap = snapshotPlayer(players[i])
      if (ActivityModel.appTrackingAllowed(snap, blockedApps, allowedApps)) list.push(snap)
    }
    list.sort(function(a, b) {
      if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1
      if (a.isProxy !== b.isProxy) return a.isProxy ? 1 : -1
      return a.appLabel.localeCompare(b.appLabel)
    })
    return list
  }

  readonly property var sourcePlayers: buildSourcePlayers()

  function playerByKey(key) {
    if (!key) return null
    for (var i = 0; i < players.length; i++) {
      if (ActivityModel.playerKey(players[i]) === key) return players[i]
    }
    return null
  }

  // Derived from the source snapshots, not from live player objects, and
  // refreshed imperatively: a plain binding here stayed null in live
  // testing even while sourcePlayers updated correctly (dependency
  // capture through the imported selection helper did not re-trigger).
  // Actions resolve the live player by key at call time instead.
  property var activeMedia: null

  onSourcePlayersChanged: { refreshActiveMedia(); refreshDisplayPlayers() }
  onPreferredPlayerKeyChanged: refreshActiveMedia()

  // Optimistic tab playback state: after a play/pause click the
  // sheet flips instantly, and authoritative reports that contradict
  // it are held off briefly (a tab mid-buffer still reports the old
  // state for a few hundred ms, which otherwise flaps the header
  // between players). The first agreeing report — or the grace
  // window expiring — hands control back to the reports.
  property string optimisticTabKey: ""
  property bool optimisticTabPlaying: false
  property double optimisticTabAt: 0

  // --- browser companion tabs ---
  // The optional extension reports one entry per playing/paused tab
  // (title, site, favicon, artwork, state) through browser_bridge.py
  // into this state file. Browsers expose only one aggregated MPRIS
  // player, so reported tabs replace the browser's MPRIS source in
  // displayPlayers; without the companion nothing changes.
  property var tabPlayers: []
  property var displayPlayers: []
  onTabPlayersChanged: refreshDisplayPlayers()

  // Remembered sheet order (keys in first-seen order, manually
  // reorderable via movePlayerUp). Play/pause changes upstream sort
  // orders constantly; this list is what keeps sheet rows still.
  property var playerOrderKeys: []

  function movePlayerTo(key, index) {
    var moved = ActivityModel.moveKey(playerOrderKeys, key, index)
    if (!moved) return false
    playerOrderKeys = moved
    refreshDisplayPlayers()
    return true
  }

  function movePlayerUp(key) {
    var idx = playerOrderKeys.indexOf(key)
    return idx > 0 && movePlayerTo(key, idx - 1)
  }

  function movePlayerDown(key) {
    var idx = playerOrderKeys.indexOf(key)
    return idx >= 0 && movePlayerTo(key, idx + 1)
  }

  function refreshDisplayPlayers() {
    var ordered = ActivityModel.orderedByKeys(
      ActivityModel.buildDisplayPlayers(sourcePlayers, tabPlayers), playerOrderKeys)
    playerOrderKeys = ordered.keys
    displayPlayers = ordered.list
    // A pick whose player/tab is gone must not resurface later (the
    // stock media service clears it the same way).
    if (preferredPlayerKey) {
      var alive = displayPlayers.some(function(p) { return p && p.key === preferredPlayerKey })
        || sourcePlayers.some(function(p) { return p && p.key === preferredPlayerKey })
      if (!alive) preferredPlayerKey = ""
    }
  }

  function sanitizeUrl(value) {
    var url = ActivityModel.sanitizeText(value, 300)
    return /^(https?|file):\/\//i.test(url) ? url : ""
  }

  function applyTabsText(raw) {
    if (!trackTabsEnabled) { tabPlayers = []; return }
    var parsed = null
    try { parsed = JSON.parse(String(raw || "")) } catch (e) { parsed = null }
    var entries = parsed && parsed.tabs ? parsed.tabs : []
    var blockedSites = ActivityModel.parseRuleList(blockedSitesText)
    var allowedSites = ActivityModel.parseRuleList(allowedSitesText)
    var now = Date.now()
    var out = []
    for (var i = 0; i < entries.length && out.length < 32; i++) {
      var entry = entries[i]
      if (!entry || !entry.sessionId) continue
      if (entry.updatedAt && now - Number(entry.updatedAt) > 90000) continue
      var title = ActivityModel.sanitizeText(entry.title, 80)
      if (title === "" && !entry.playing) continue
      if (!ActivityModel.tabTrackingAllowed(entry.hostname, blockedSites, allowedSites)) continue
      // Hold an optimistic play/pause flip against contradicting
      // reports for a grace window (see optimisticTab* above).
      var entryKey = "tab:" + ActivityModel.sanitizeText(entry.sessionId, 80)
      if (root.optimisticTabKey === entryKey) {
        if ((entry.playing === true) === root.optimisticTabPlaying) {
          root.optimisticTabKey = ""
        } else if (now - root.optimisticTabAt < 1500) {
          entry.playing = root.optimisticTabPlaying
        } else {
          root.optimisticTabKey = ""
        }
      }
      // Prefer the durable unsigned YouTube thumbnail (derived by the
      // bridge, or rebuilt here from the video id / signed artwork
      // path) over the expiring signed artwork URL.
      var tabArt = sanitizeUrl(entry.thumbnailUrl)
        || sanitizeUrl(ActivityModel.youtubeArtworkUrl(entry.videoId, entry.artworkUrl))
        || sanitizeUrl(entry.faviconUrl)
      out.push({
        key: "tab:" + ActivityModel.sanitizeText(entry.sessionId, 80),
        title: title,
        artist: ActivityModel.sanitizeText(entry.artist, 60),
        album: "",
        appLabel: ActivityModel.siteLabelForHostname(entry.hostname) || "Browser",
        hostname: ActivityModel.sanitizeText(entry.hostname, 80).toLowerCase(),
        browser: ActivityModel.sanitizeText(entry.browser, 32).toLowerCase(),
        iconName: "",
        iconUrl: sanitizeUrl(entry.faviconUrl),
        artUrl: tabArt,
        videoId: ActivityModel.isValidYoutubeVideoId(entry.videoId)
          ? ActivityModel.sanitizeText(entry.videoId, 20) : "",
        isPlaying: entry.playing === true,
        isProxy: false,
        isTab: true,
        // The extension executes transport on the tab's own media
        // element, so each tab carries its own capabilities (older
        // extensions report none and stay display-only).
        canPlay: entry.canPlay === true,
        canPause: entry.canPlay === true,
        canTogglePlaying: entry.canPlay === true,
        canGoNext: entry.canNext === true,
        canGoPrevious: entry.canPrev === true,
        canToggleCamera: entry.canCamera === true,
        cameraOn: entry.cameraOn === true ? true : (entry.cameraOn === false ? false : null)
      })
    }
    out.sort(function(a, b) {
      if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1
      return a.appLabel.localeCompare(b.appLabel)
    })
    tabPlayers = out
  }

  readonly property string tabsStatePath: (Quickshell.env("XDG_STATE_HOME")
    || ((Quickshell.env("HOME") || "") + "/.local/state"))
    + "/james0507.activity/tabs.json"

  FileView {
    id: tabsFile
    path: root.tabsStatePath
    watchChanges: true
    printErrors: false
    onLoaded: root.applyTabsText(text())
    onLoadFailed: root.tabPlayers = []
    onFileChanged: reload()
  }

  // Re-parse periodically so tabs whose pages closed (last report now
  // stale) expire even when the state file itself stops changing.
  Timer {
    interval: 5000
    repeat: true
    running: true
    onTriggered: root.applyTabsText(tabsFile.text())
  }

  function refreshActiveMedia() {
    activeMedia = pickActiveMedia()
  }

  function pickActiveMedia() {
    var key = ActivityModel.selectActiveSourceKey(sourcePlayers, preferredPlayerKey)
    if (!key) return null
    for (var i = 0; i < sourcePlayers.length; i++) {
      if (sourcePlayers[i].key === key) return sourcePlayers[i]
    }
    return null
  }

  function activePlayerObject() {
    return activeMedia ? playerByKey(activeMedia.key) : null
  }

  function selectPlayer(key) {
    if (String(key).indexOf("tab:") === 0) {
      preferredPlayerKey = key
      return true
    }
    var player = playerByKey(key)
    if (!player || !ActivityModel.hasTrack(player)) return false
    preferredPlayerKey = key
    return true
  }

  readonly property string bridgePath: decodeURIComponent(
    Qt.resolvedUrl("browser_bridge.py").toString().replace(/^file:\/\//, ""))

  // Queue a transport command for one companion tab. The bridge hands
  // it back in the reply to that tab's next report (see
  // browser_bridge.py), the extension's background worker forwards it
  // to the tab, and the tab's content script plays/pauses its own
  // media element. Browsers aggregate every tab into one MPRIS
  // player, so this is the only way to address a specific tab.
  function tabAction(action, key) {
    var sessionId = String(key || "").replace(/^tab:/, "")
    if (sessionId === "") return false
    Quickshell.execDetached(["python3", bridgePath, "--command", sessionId, action])
    return true
  }

  // An explicit key is required: with no key there is no action, never a
  // fallback to whatever player the service currently prefers. The
  // widget resolves the key for the player it is showing, so transport
  // can never land on a different player than the one on screen.
  function mediaAction(action, key) {
    if (key && String(key).indexOf("tab:") === 0) {
      // Only queue what this tab's extension reported it can do; tabs
      // from older extension builds remain display-only.
      var tab = null
      for (var t = 0; t < displayPlayers.length; t++) {
        if (displayPlayers[t] && displayPlayers[t].key === key) tab = displayPlayers[t]
      }
      if (!tab) return false
      var capable = action === "playPause"
        ? (tab.canTogglePlaying === true || tab.canPlay === true || tab.canPause === true)
        : action === "next" ? tab.canGoNext === true
        : action === "previous" ? tab.canGoPrevious === true
        : action === "toggleCamera" ? tab.canToggleCamera === true : false
      if (!capable) return false
      var tabHandled = tabAction(action, key)
      if (tabHandled) {
        preferredPlayerKey = key
        if (action === "playPause") {
          // Optimistic flip: the sheet icon follows the click
          // immediately instead of waiting for the tab's next report
          // to round-trip through tabs.json (~0.5 s). The report that
          // follows execution reconciles (or snaps back on failure,
          // after the grace window in applyTabsText).
          var optimistic = []
          for (var o = 0; o < tabPlayers.length; o++) {
            var tp = tabPlayers[o]
            if (tp && tp.key === key)
              tp = Object.assign({}, tp, { isPlaying: !tp.isPlaying })
            optimistic.push(tp)
          }
          tabPlayers = optimistic
          optimisticTabKey = key
          optimisticTabPlaying = !(tab && tab.isPlaying === true)
          optimisticTabAt = Date.now()
        }
      }
      return tabHandled
    }
    var player = key ? playerByKey(key) : null
    if (!player) return false
    var handled = false
    if (action === "next" && player.canGoNext) { player.next(); handled = true }
    else if (action === "previous" && player.canGoPrevious) { player.previous(); handled = true }
    else if (action === "playPause") {
      if (player.isPlaying && player.canPause) { player.pause(); handled = true }
      else if (!player.isPlaying && player.canPlay) { player.play(); handled = true }
      else if (player.canTogglePlaying) { player.togglePlaying(); handled = true }
    }
    if (handled) {
      // Follow the player that was just acted on (stock parity), unless
      // it is a browser session standing in for a tab: the tab pin the
      // user picked stays in charge of the sheet header then.
      var actedKey = ActivityModel.playerKey(player)
      var shown = displayPlayers.some(function(p) { return p && p.key === actedKey })
      if (shown) preferredPlayerKey = actedKey
    }
    return handled
  }

  // --- microphone (PipeWire capture streams) ---

  readonly property var defaultSource: Pipewire.defaultAudioSource
  readonly property bool micViaWpctl: UntypedInput.active
  readonly property bool micMuted: micViaWpctl
    ? (!UntypedInput.known || UntypedInput.muted)
    : (defaultSource && defaultSource.audio ? defaultSource.audio.muted : false)

  function toggleMicMute() {
    if (micViaWpctl) {
      if (UntypedInput.known) UntypedInput.setMuted(!UntypedInput.muted)
      return
    }
    if (defaultSource && defaultSource.audio)
      defaultSource.audio.muted = !defaultSource.audio.muted
  }

  readonly property var nodeNames: {
    var names = []
    for (var i = 0; i < nodes.length; i++)
      if (nodes[i] && nodes[i].name) names.push(String(nodes[i].name))
    return names
  }

  function buildMic() {
    var present = false
    var live = false
    var liveApps = []
    var mutedApps = []
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i]
      if (!ActivityModel.isMicCaptureStream(node)) continue
      // The shell's own level meters and a platform's audio processing are
      // not an app using the microphone (same rule as omarchy.microphone).
      if (AudioNodes.isShellLevelMeter(node.name)) continue
      if (AudioNodes.platformHides(node.name, nodeNames)) continue
      present = true
      var label = ActivityModel.rawStreamLabel(node)
      if (ActivityModel.micStreamState(node) === "muted") mutedApps.push(label)
      else { live = true; liveApps.push(label) }
    }
    return {
      present: present,
      // Stock microphone rule: a stream holding the mic still reads
      // muted while the system source is muted.
      live: ActivityModel.micEffectiveLive(live, micMuted),
      streamLive: live,
      systemMuted: micMuted,
      apps: ActivityModel.uniqueLabels(liveApps.concat(mutedApps))
    }
  }

  readonly property var micSnapshot: buildMic()

  // --- camera (PipeWire video source linked to an app stream) ---

  function buildCameraUsers() {
    var users = []
    for (var i = 0; i < linkGroups.length; i++) {
      var group = linkGroups[i]
      if (!group) continue
      if (!ActivityModel.isCameraLink(group.source, group.target)) continue
      users.push({
        app: ActivityModel.rawStreamLabel(group.target),
        device: String(group.source.description || group.source.name || "")
      })
    }
    return ActivityModel.uniqueCameraUsers(users)
  }

  readonly property var cameraUsers: buildCameraUsers()

  // Node properties stay empty until a node is bound; track every node the
  // snapshots above read labels or mute state from.
  readonly property var trackedNodes: collectTrackedNodes()

  // PipeWire playback stream nodes that could be the given player's
  // audio output (for the sheet header's level-driven wave). Browser
  // tabs match by browser kind (their streams share identical props,
  // so this is the browser's whole stream group — the loudest live
  // one drives the wave); desktop players match by application name.
  // Holder object: mutating .list does not notify, so the BarWidget
  // Repeater model binding that reads via playbackNodesForPlayer
  // cannot loop on cache writes.
  property var _peakCacheHolder: ({ list: [] })

  function playbackNodesForPlayer(snap) {
    if (!snap) return []
    var out = []
    for (var i = 0; i < nodes.length; i++) {
      if (ActivityModel.playbackNodeMatchesPlayer(nodes[i], snap)) out.push(nodes[i])
    }
    // Return the identical array instance when the candidate set is
    // unchanged: BarWidget binds this as a Repeater model, and a fresh
    // array identity every refresh would recreate the peak monitors
    // before they can lock onto their streams (peak stuck at 0).
    var cached = _peakCacheHolder.list
    if (cached.length === out.length) {
      var same = true
      for (var j = 0; j < out.length; j++) {
        if (cached[j] !== out[j]) same = false
      }
      if (same) return cached
    }
    _peakCacheHolder.list = out
    return out
  }

  function collectTrackedNodes() {
    var list = []
    function add(node) {
      if (node && list.indexOf(node) === -1) list.push(node)
    }
    add(defaultSource)
    for (var i = 0; i < nodes.length; i++) {
      if (ActivityModel.isMicCaptureStream(nodes[i])) add(nodes[i])
      if (ActivityModel.isPlaybackStream(nodes[i])) add(nodes[i])
    }
    for (var j = 0; j < linkGroups.length; j++) {
      var group = linkGroups[j]
      if (group && ActivityModel.isCameraLink(group.source, group.target)) {
        add(group.source)
        add(group.target)
      }
    }
    return list
  }

  PwObjectTracker { objects: root.trackedNodes }

  // --- screen recording ---

  function refreshRecording() {
    if (recordingProc.running) return
    recordingProc.command = ["omarchy-capture-screenrecording", "--status"]
    recordingProc.running = true
  }

  function stopRecording() {
    Quickshell.execDetached(["omarchy-capture-screenrecording", "--stop-recording"])
    root.recording = false
    recordingRecheck.restart()
  }

  Timer {
    interval: 5000
    repeat: true
    running: true
    onTriggered: root.refreshRecording()
  }

  Timer {
    id: recordingRecheck
    interval: 600
    onTriggered: root.refreshRecording()
  }

  Process {
    id: recordingProc
    onExited: function(exitCode) { root.recording = exitCode === 0 }
  }

  Component.onCompleted: { refreshRecording(); refreshActiveMedia(); refreshDisplayPlayers() }

  // --- IPC ---

  function statusJson() {
    return JSON.stringify({
      media: activeMedia,
      sources: sourcePlayers,
      displayPlayers: displayPlayers,
      tabs: tabPlayers,
      microphone: micSnapshot,
      micMuted: micMuted,
      cameraUsers: cameraUsers,
      recording: recording
    })
  }

  // Playback-stream identification dump (for matching MPRIS/tab
  // players to PipeWire stream nodes for level metering).
  function debugAudio() {
    var out = []
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i]
      if (!node || !node.isStream || !node.audio) continue
      var p = ActivityModel.nodeProps(node)
      out.push({
        name: String(node.name || ""),
        type: String(node.type || ""),
        isSink: node.isSink === true,
        description: String(node.description || ""),
        appName: String(p["application.name"] || ""),
        mediaName: String(p["media.name"] || ""),
        mediaTitle: String(p["media.title"] || ""),
        nodeNameProp: String(p["node.name"] || ""),
        processId: String(p["application.process.id"] || ""),
        muted: !!(node.audio && node.audio.muted)
      })
    }
    return out
  }

  function debugLinks() {
    var out = []
    for (var i = 0; i < linkGroups.length; i++) {
      var g = linkGroups[i]
      if (!g) continue
      out.push({
        srcName: g.source ? String(g.source.name || "") : null,
        srcType: g.source ? String(g.source.type || "") : null,
        srcIsStream: g.source ? g.source.isStream : null,
        srcIsSink: g.source ? g.source.isSink : null,
        srcDesc: g.source ? String(g.source.description || "") : null,
        tgtName: g.target ? String(g.target.name || "") : null,
        tgtType: g.target ? String(g.target.type || "") : null,
        tgtIsStream: g.target ? g.target.isStream : null,
        tgtIsSink: g.target ? g.target.isSink : null,
        isCamLink: ActivityModel.isCameraLink(g.source, g.target),
        srcIsVideo: g.source ? ActivityModel.isVideoSourceNode(g.source) : null
      })
    }
    return out
  }

  ShellIpc {
    target: "james0507.activity"

    function status(): string {
      return root.statusJson()
    }

    function debug(): string {
      var first = root.sourcePlayers.length > 0 ? root.sourcePlayers[0] : null
      return JSON.stringify({
        mediaProp: root.activeMedia,
        livePick: root.pickActiveMedia(),
        liveKey: ActivityModel.selectActiveSourceKey(root.sourcePlayers, root.preferredPlayerKey),
        preferredKey: root.preferredPlayerKey,
        sourcesLen: root.sourcePlayers.length,
        firstTitle: first ? first.title : null,
        firstIsPlaying: first ? first.isPlaying : null,
        firstKey: first ? first.key : null,
        selectType: typeof ActivityModel.selectActiveSourceKey,
        isArray: Array.isArray(root.sourcePlayers),
        linkDebug: root.debugLinks(),
        audioDebug: root.debugAudio()
      })
    }

    function refresh(): string {
      root.refreshRecording()
      return "ok"
    }

    // Transport for the player the badge is showing, resolved exactly
    // like the sheet header (tabs via the companion extension,
    // MPRIS players by key). Bindable to keys, like omarchy.media's IPC.
    function act(action: string): string {
      var displayKey = ActivityModel.selectActiveSourceKey(root.displayPlayers, root.preferredPlayerKey)
      var shown = null
      for (var i = 0; i < root.displayPlayers.length; i++) {
        if (root.displayPlayers[i].key === displayKey) shown = root.displayPlayers[i]
      }
      var source = ActivityModel.findTransportSource(shown, root.sourcePlayers)
      if (!source) return "unhandled"
      return root.mediaAction(action, source.key) ? "ok" : "unhandled"
    }

    function playPause(): string { return act("playPause") }
    function next(): string { return act("next") }
    function previous(): string { return act("previous") }

    // Move one player/tab in the (otherwise stable) sheet order.
    // Takes the player's display key (see `status`).
    function moveUp(key: string): string {
      return root.movePlayerUp(String(key || "")) ? "ok" : "unhandled"
    }

    function moveDown(key: string): string {
      return root.movePlayerDown(String(key || "")) ? "ok" : "unhandled"
    }

    function moveTo(key: string, index: int): string {
      return root.movePlayerTo(String(key || ""), index) ? "ok" : "unhandled"
    }
  }
}
