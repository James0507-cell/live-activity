import QtQuick
import Quickshell
import Quickshell.Services.Pipewire
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "ActivityModel.js" as ActivityModel

// The badge: a pill holding the running players' app logos (stacked,
// capped, with an overflow count), a player count when several run, and
// a glyph per live capture (microphone, camera, recording). Nothing at
// all while idle. Click opens the player sheet: the active player up
// top, every other running player with its own controls below it.
//
// Left click: sheet · Right click: play/pause the shown player when it
// has a transport source (or mic mute when no media) · Middle click /
// scroll: next / previous track. Transport never acts on a player other
// than the one shown: a tab borrows its browser session only on a title
// match, and without one the click opens the sheet instead.
BarWidget {
  id: root
  moduleName: "james0507.activity"

  property bool popupOpen: false
  function close() { popupOpen = false }

  // Wheel bursts (touchpads emit many small deltas) must not skip
  // through a playlist: one skip per gesture window.
  property double lastWheelActionAt: 0

  // Preview overrides for `omarchy agent look plugin --set`, e.g.
  // --set demoMedia='{"key":"x","title":"Song","artist":"Artist","appLabel":"Spotify","iconName":"spotify","isPlaying":true}'
  // --set demoPlayers='[{"key":"a","title":"One","appLabel":"Spotify","iconName":"spotify","isPlaying":true},{"key":"b","title":"Two","appLabel":"Chromium","iconName":"chromium","isPlaying":false}]'
  // --set demoMic='{"present":true,"live":true,"apps":["Zoom"]}'
  // --set demoCameraUsers='[{"app":"Google Meet","device":"Integrated Camera (V4L2)"}]'
  // --set demoRecording=true
  property var demoMedia: null
  property var demoPlayers: null
  property var demoMic: null
  property var demoCameraUsers: null
  property bool demoRecording: false

  readonly property var service: bar && bar.shell && typeof bar.shell.serviceFor === "function"
    ? bar.shell.serviceFor("james0507.activity") : null

  // `omarchy bar set` stores booleans as strings ("true"/"false")
  // while the settings UI writes real booleans — accept both.
  function boolSetting(name, fallback) {
    var v = setting(name, fallback)
    if (v === false || v === "false") return false
    if (v === true || v === "true") return true
    return fallback
  }

  readonly property bool showMedia: boolSetting("showMedia", true)
  readonly property bool showPausedSetting: boolSetting("showPaused", true)
  readonly property bool showMicrophone: boolSetting("showMicrophone", true)
  readonly property bool showCamera: boolSetting("showCamera", true)
  readonly property bool showRecordingSetting: boolSetting("showScreenRecording", true)
  readonly property bool showTrackLabel: boolSetting("showTrackLabel", false)
  readonly property int maxLogos: {
    var n = parseInt(setting("maxPlayerLogos", 3), 10)
    return isNaN(n) ? 3 : Math.max(1, Math.min(5, n))
  }

  // Tracking configuration lives in the widget's settings; the
  // service does the filtering, so bind the values through to it
  // (multiple monitors bind the same values — harmless).
  Binding {
    target: root.service
    property: "trackTabsEnabled"
    value: root.boolSetting("trackBrowserTabs", true)
    when: root.service !== null
  }
  Binding {
    target: root.service
    property: "blockedSitesText"
    value: String(root.setting("blockedSites", "") || "")
    when: root.service !== null
  }
  Binding {
    target: root.service
    property: "allowedSitesText"
    value: String(root.setting("allowedSites", "") || "")
    when: root.service !== null
  }
  Binding {
    target: root.service
    property: "blockedAppsText"
    value: String(root.setting("blockedApps", "") || "")
    when: root.service !== null
  }
  Binding {
    target: root.service
    property: "allowedAppsText"
    value: String(root.setting("allowedApps", "") || "")
    when: root.service !== null
  }

  // Every running player the badge/sheet should know about: all MPRIS
  // sources with a track (same app several times included), filtered by
  // the media settings. Service order is playing first, proxies last.
  function buildVisiblePlayers() {
    if (!showMedia) return []
    var servicePlayers = []
    if (service) {
      // displayPlayers merges companion browser tabs over the browser's
      // single aggregated MPRIS player; fall back to raw sources.
      servicePlayers = service.displayPlayers && service.displayPlayers.length > 0
        ? service.displayPlayers : service.sourcePlayers
    }
    var all = demoPlayers !== null ? demoPlayers
      : (demoMedia !== null ? [demoMedia] : servicePlayers)
    var out = []
    for (var i = 0; i < all.length; i++) {
      var p = all[i]
      if (p && (p.isPlaying || showPausedSetting)) out.push(p)
    }
    return out
  }

  readonly property var visiblePlayers: buildVisiblePlayers()
  readonly property int playerCount: visiblePlayers.length

  // The player the sheet header follows: the service's pick (explicit
  // user selection while playing, else the first playing player).
  function buildActiveMedia() {
    // A user-selected call tab sticks in the header even when it
    // reports paused (camera off, stage in an unreachable frame):
    // its mic/camera controls are the point of selecting it, and
    // media selection semantics (preferred wins while playing) would
    // otherwise bounce the header to whatever else is playing.
    if (service && service.preferredPlayerKey) {
      for (var c = 0; c < visiblePlayers.length; c++) {
        var candidate = visiblePlayers[c]
        if (candidate && candidate.key === service.preferredPlayerKey
          && ActivityModel.isCallTab(candidate)) return candidate
      }
    }
    var key = ActivityModel.selectActiveSourceKey(visiblePlayers,
      service ? service.preferredPlayerKey : "")
    for (var i = 0; i < visiblePlayers.length; i++) {
      if (visiblePlayers[i].key === key) return visiblePlayers[i]
    }
    return null
  }

  readonly property var media: buildActiveMedia()

  // Companion tabs have no MPRIS player of their own; the extension
  // controls each tab directly, so a tab is its own transport source
  // (its can* flags come from the extension report) and every tab —
  // not just the one the browser's aggregated session follows — gets
  // working controls.
  readonly property var transportCandidates: service ? service.sourcePlayers : visiblePlayers
  readonly property var transportSource: media
    ? ActivityModel.findTransportSource(media, transportCandidates) : null

  function transportKeyForActive() {
    return transportSource ? transportSource.key : ""
  }
  readonly property bool mediaVisible: media !== null

  // One logo per app for the pill stack, capped by maxLogos; overflow
  // counts the remaining apps (instances are counted by playerCount).
  readonly property var logoPlayers: ActivityModel.uniquePlayerLogos(visiblePlayers)
  readonly property var stackedPlayers: logoPlayers.slice(0, maxLogos)
  readonly property int overflowLogos: Math.max(0, logoPlayers.length - maxLogos)
  // Set when a row drag ends, so the release click doesn't also
  // select the row it just dropped.
  property double suppressRowClickUntil: 0

  readonly property var mic: demoMic !== null ? demoMic
    : (service ? service.micSnapshot : null)
  readonly property var cameraUsers: demoCameraUsers !== null ? demoCameraUsers
    : (service ? service.cameraUsers : [])
  readonly property bool recordingActive: demoRecording
    || (service ? service.recording === true : false)

  readonly property bool micVisible: showMicrophone && mic !== null && mic.present === true
  readonly property bool cameraVisible: showCamera && cameraUsers !== null && cameraUsers.length > 0
  readonly property bool recordingVisible: showRecordingSetting && recordingActive
  readonly property bool captureVisible: micVisible || cameraVisible || recordingVisible
  readonly property bool anyActive: playerCount > 0 || captureVisible

  readonly property color fgCol: bar ? bar.barForeground : Commons.Color.foreground
  readonly property color urgentCol: bar ? bar.urgent : Commons.Color.urgent
  readonly property string fontFam: bar ? bar.fontFamily : Style.font.family
  readonly property bool acceptsUnderFullscreen: true

  Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  function playerIconUrl(player) {
    if (!player) return ""
    var icon = ""
    var entry = null
    var wanted = String(player.iconName || "")
    if (wanted !== "") {
      try { entry = DesktopEntries.byId(wanted) } catch (e) { entry = null }
    }
    if (entry && entry.icon) icon = String(entry.icon)
    else icon = wanted
    if (icon === "") icon = String(player.appLabel || "")
    if (icon.charAt(0) === "/") return Util.fileUrl(icon)
    if (icon !== "") {
      var themed = Quickshell.iconPath(icon, true)
      if (themed && String(themed).length > 0) return themed
      // Tab snapshots carry a brand label ("YouTube") rather than a
      // desktop-entry id; the themed brand icon is lowercase ("youtube").
      var lower = icon.toLowerCase()
      if (lower !== icon) {
        var themedLower = Quickshell.iconPath(lower, true)
        if (themedLower && String(themedLower).length > 0) return themedLower
      }
    }
    return Quickshell.iconPath("application-x-executable", true)
  }

  function tooltipLine() {
    var lines = []
    if (playerCount > 0) {
      if (playerCount === 1) {
        var label = ActivityModel.trackLabel(media)
        var app = ActivityModel.sanitizeText(media ? media.appLabel : "", 40)
        var head = media && media.isPlaying ? strings.t("activity.tooltip.playing")
          : strings.t("activity.tooltip.paused")
        lines.push(head + (label ? ": " + label : "") + (app ? " (" + app + ")" : ""))
      } else {
        lines.push(strings.tn("activity.tooltip.players", playerCount)
          .arg(Commons.I18n.formatNumber(playerCount)))
        var shown = Math.min(playerCount, 4)
        for (var i = 0; i < shown; i++) {
          var p = visiblePlayers[i]
          var pLabel = ActivityModel.trackLabel(p)
          var pApp = ActivityModel.sanitizeText(p.appLabel, 40)
          var state = p.isPlaying ? strings.t("activity.tooltip.playing")
            : strings.t("activity.tooltip.paused")
          lines.push(state + ": "
            + (pLabel ? pLabel : strings.t("activity.unknownApp"))
            + (pApp ? " (" + pApp + ")" : ""))
        }
        if (playerCount > shown)
          lines.push(strings.tn("activity.tooltip.morePlayers", playerCount - shown)
            .arg(Commons.I18n.formatNumber(playerCount - shown)))
      }
    }
    if (micVisible) {
      var micApps = mic.apps && mic.apps.length > 0 ? mic.apps.join(", ")
        : strings.t("activity.unknownApp")
      lines.push((mic.live ? strings.t("activity.tooltip.micLive")
        : strings.t("activity.tooltip.micMuted")) + ": " + micApps)
    }
    if (cameraVisible) {
      var camApps = []
      for (var j = 0; j < cameraUsers.length; j++) {
        var camLabel = ActivityModel.sanitizeText(cameraUsers[j].app, 60)
        camApps.push(camLabel !== "" ? camLabel : strings.t("activity.unknownApp"))
      }
      lines.push(strings.t("activity.tooltip.camera") + ": " + ActivityModel.uniqueLabels(camApps).join(", "))
    }
    if (recordingVisible) lines.push(strings.t("activity.tooltip.recording"))
    // The bindings themselves, spelled out for the current state.
    lines.push(strings.t("activity.hint.open"))
    if (mediaVisible && transportSource !== null
      && (transportSource.canTogglePlaying === true || transportSource.canPlay === true
        || transportSource.canPause === true))
      lines.push(strings.t("activity.hint.playPause"))
    else if (!mediaVisible && micVisible)
      lines.push(strings.t("activity.hint.muteMic"))
    if (mediaVisible && transportSource !== null
      && (transportSource.canGoNext === true || transportSource.canGoPrevious === true))
      lines.push(strings.t("activity.hint.skip"))
    // The tooltip sink renders rich text; escape everything dynamic.
    var escaped = []
    for (var k = 0; k < lines.length; k++)
      escaped.push(ActivityModel.escapeTooltipText(lines[k]))
    return escaped.join("\n")
  }

  readonly property string tooltipSummary: tooltipLine()

  visible: anyActive
  implicitWidth: !visible ? 0 : pill.implicitWidth
  implicitHeight: visible ? (vertical ? pill.implicitHeight : barSize) : barSize

  // One player's app logo, sized for the pill stack. The fallback glyph
  // sits behind the image so a missing icon still reads as a player.
  component PlayerLogo: Item {
    property var player: null
    property int logoSize: Style.space(18)
    // The pill shows logos only: a tab's site favicon (YouTube tabs
    // badge as the YouTube logo), else the app icon below. Content
    // artwork — YouTube thumbnails, album art — belongs in the sheet
    // (header and player rows), never in the pill.
    readonly property url siteUrl: player && player.iconUrl ? player.iconUrl : ""

    implicitWidth: logoSize
    implicitHeight: logoSize
    width: logoSize
    height: logoSize
    clip: true

    Text {
      textFormat: Text.PlainText
      anchors.centerIn: parent
      visible: siteImg.status !== Image.Ready && appImg.status !== Image.Ready
      text: "󰝚"
      color: root.fgCol
      font.family: root.fontFam
      font.pixelSize: Style.font.body
    }

    Image {
      id: appImg
      anchors.fill: parent
      source: root.playerIconUrl(parent.player)
      fillMode: Image.PreserveAspectFit
      smooth: true
      visible: status === Image.Ready && siteImg.status !== Image.Ready
    }

    Image {
      id: siteImg
      anchors.fill: parent
      source: parent.siteUrl
      fillMode: Image.PreserveAspectFit
      smooth: true
      visible: status === Image.Ready
    }

    // Playing players carry a small status dot. Logos themselves are
    // never dimmed — they render at full opacity over the pill's
    // theme fill (paused state reads from the dot's absence and the
    // tooltip).
    Rectangle {
      width: Style.space(5)
      height: Style.space(5)
      radius: width / 2
      anchors.right: parent.right
      anchors.bottom: parent.bottom
      color: Commons.Color.accent
      border.width: 1
      border.color: Commons.Color.popups.background
      visible: parent.player !== null && parent.player.isPlaying === true
    }
  }

  component CaptureGlyph: Text {
    property string glyph: ""
    property bool urgent: false
    property bool dimmed: false
    textFormat: Text.PlainText
    text: glyph
    // Full-strength foreground even when muted (the glyph itself
    // differs from the live one).
    color: urgent ? root.urgentCol : root.fgCol
    font.family: root.fontFam
    font.pixelSize: Style.font.body
  }

  component CountChip: BorderSurface {
    property string label: ""
    implicitWidth: chipText.implicitWidth + Style.space(10)
    implicitHeight: Style.space(16)
    radius: implicitHeight / 2
    color: Style.normalFillFor(root.fgCol, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

    Text {
      id: chipText
      textFormat: Text.PlainText
      anchors.centerIn: parent
      text: parent.label
      color: root.fgCol
      font.family: root.fontFam
      font.pixelSize: Style.font.caption
      font.bold: true
    }
  }

  // The pill itself: app-logo stack + overflow + player count, a divider,
  // then one glyph per live capture, then the optional track label.
  BorderSurface {
    id: pill
    anchors.centerIn: parent
    width: root.vertical ? (root.barSize - Style.space(4)) : implicitWidth
    height: root.vertical ? implicitHeight : (root.barSize - Style.space(4))
    implicitWidth: pillRow.implicitWidth + Style.space(16)
    implicitHeight: pillCol.implicitHeight + Style.space(12)
    radius: Math.min(width, height) / 2
    color: pillMouse.containsMouse
      ? Style.hoverFillFor(root.fgCol, Commons.Color.accent)
      : Style.normalFillFor(root.fgCol, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

    // Track-label measurement (see the label Text below): TextMetrics
    // reports the full text width independent of elide/width, unlike
    // Text.implicitWidth which collapses to the current width.
    TextMetrics {
      id: labelMetrics
      font.family: root.fontFam
      font.pixelSize: Style.font.body
      text: ActivityModel.trackLabel(root.media)
    }

    Row {
      id: pillRow
      anchors.centerIn: parent
      spacing: Style.space(6)
      visible: !root.vertical

      Row {
        spacing: root.stackedPlayers.length > 1 ? -Style.space(5) : 0
        anchors.verticalCenter: parent.verticalCenter
        visible: root.playerCount > 0

        Repeater {
          model: root.stackedPlayers
          delegate: PlayerLogo {
            required property var modelData
            player: modelData
            anchors.verticalCenter: parent.verticalCenter
          }
        }
      }

      CountChip {
        anchors.verticalCenter: parent.verticalCenter
        visible: root.overflowLogos > 0
        label: "+" + root.overflowLogos
      }

      Rectangle {
        anchors.verticalCenter: parent.verticalCenter
        visible: root.playerCount > 0 && root.captureVisible
        width: Math.max(1, Style.space(1))
        height: Style.space(14)
        color: root.fgCol
        opacity: 0.35
      }

      CaptureGlyph {
        anchors.verticalCenter: parent.verticalCenter
        visible: root.micVisible
        glyph: root.mic && root.mic.live ? "󰍬" : "󰍭"
        urgent: root.mic !== null && root.mic.live === true
        dimmed: root.mic === null || root.mic.live !== true
      }

      CaptureGlyph {
        anchors.verticalCenter: parent.verticalCenter
        visible: root.cameraVisible
        glyph: "󰄀"
        urgent: true
      }

      CaptureGlyph {
        anchors.verticalCenter: parent.verticalCenter
        visible: root.recordingVisible
        glyph: "󰻂"
        urgent: true
      }

      Text {
        anchors.verticalCenter: parent.verticalCenter
        visible: root.showTrackLabel && root.mediaVisible
        width: visible ? Math.min(Style.space(170), labelMetrics.width) : 0
        clip: true
        textFormat: Text.PlainText
        text: ActivityModel.trackLabel(root.media)
        color: root.fgCol
        font.family: root.fontFam
        font.pixelSize: Style.font.body
        elide: Text.ElideRight
      }
    }

    Column {
      id: pillCol
      anchors.centerIn: parent
      spacing: Style.space(4)
      visible: root.vertical

      Column {
        anchors.horizontalCenter: parent.horizontalCenter
        spacing: root.stackedPlayers.length > 1 ? -Style.space(5) : 0
        visible: root.playerCount > 0

        Repeater {
          model: root.stackedPlayers
          delegate: PlayerLogo {
            required property var modelData
            player: modelData
            anchors.horizontalCenter: parent.horizontalCenter
          }
        }
      }

      CountChip {
        anchors.horizontalCenter: parent.horizontalCenter
        visible: root.overflowLogos > 0
        label: "+" + root.overflowLogos
      }

      Rectangle {
        anchors.horizontalCenter: parent.horizontalCenter
        visible: root.playerCount > 0 && root.captureVisible
        width: Style.space(14)
        height: Math.max(1, Style.space(1))
        color: root.fgCol
        opacity: 0.35
      }

      CaptureGlyph {
        anchors.horizontalCenter: parent.horizontalCenter
        visible: root.micVisible
        glyph: root.mic && root.mic.live ? "󰍬" : "󰍭"
        urgent: root.mic !== null && root.mic.live === true
        dimmed: root.mic === null || root.mic.live !== true
      }

      CaptureGlyph {
        anchors.horizontalCenter: parent.horizontalCenter
        visible: root.cameraVisible
        glyph: "󰄀"
        urgent: true
      }

      CaptureGlyph {
        anchors.horizontalCenter: parent.horizontalCenter
        visible: root.recordingVisible
        glyph: "󰻂"
        urgent: true
      }
    }
  }

  MouseArea {
    id: pillMouse
    anchors.fill: parent
    hoverEnabled: true
    cursorShape: Qt.PointingHandCursor
    acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.MiddleButton

    onClicked: function(mouse) {
      if (mouse.button === Qt.MiddleButton) {
        // Next only when the shown player has a transport source that
        // can; otherwise the click opens the sheet (it never acts on
        // some other player, and never silently does nothing).
        var skipped = root.mediaVisible && root.transportSource !== null && root.service
          && root.service.mediaAction("next", root.transportKeyForActive())
        if (!skipped) root.popupOpen = !root.popupOpen
      } else if (mouse.button === Qt.RightButton) {
        var toggled = root.mediaVisible && root.transportSource !== null && root.service
          && root.service.mediaAction("playPause", root.transportKeyForActive())
        if (toggled) return
        if (!root.mediaVisible && root.micVisible && root.service) root.service.toggleMicMute()
        else root.popupOpen = !root.popupOpen
      } else {
        root.popupOpen = !root.popupOpen
      }
    }
    onWheel: function(wheel) {
      if (!root.mediaVisible || !root.service || root.transportSource === null) return
      var now = Date.now()
      if (now - root.lastWheelActionAt < 300) return
      root.lastWheelActionAt = now
      if (wheel.angleDelta.y > 0) root.service.mediaAction("previous", root.transportKeyForActive())
      else if (wheel.angleDelta.y < 0) root.service.mediaAction("next", root.transportKeyForActive())
    }
    onEntered: if (root.bar) root.bar.showTooltip(root, root.tooltipSummary)
    onExited: if (root.bar) root.bar.hideTooltip(root)
  }

  // Small-caps section heading shared by the sheet's sections.
  component SectionTitle: Text {
    property string label: ""
    textFormat: Text.PlainText
    text: label.toUpperCase()
    color: Qt.darker(Commons.Color.popups.text, 1.35)
    font.family: Style.font.family
    font.pixelSize: Style.font.caption
    font.bold: true
    elide: Text.ElideRight
    width: parent ? parent.width : 0
  }

  // Rounded app-icon tile used by the sheet's player rows.
  component PlayerTile: BorderSurface {
    property var player: null
    property int tileSize: Style.space(38)
    readonly property string artToUse: player ? (player.artUrl || player.iconUrl || "") : ""
    width: tileSize
    height: tileSize
    radius: Style.spacing.labelGap
    color: Style.normalFillFor(root.fgCol, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

    Text {
      textFormat: Text.PlainText
      anchors.centerIn: parent
      visible: artImg.status !== Image.Ready && appTileImg.status !== Image.Ready
      text: "󰝚"
      color: root.fgCol
      font.family: root.fontFam
      font.pixelSize: Style.font.subtitle
    }

    Image {
      id: appTileImg
      anchors.fill: parent
      anchors.margins: Style.space(7)
      source: root.playerIconUrl(parent.player)
      fillMode: Image.PreserveAspectFit
      smooth: true
      visible: status === Image.Ready && artImg.status !== Image.Ready
    }

    SizedImage {
      id: artImg
      anchors.fill: parent
      anchors.margins: Style.space(2)
      crop: true
      url: parent.artToUse
      visible: String(url) !== "" && status === Image.Ready
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(360))
    contentHeight: popup.fittedContentHeight(column.implicitHeight)

    Column {
      id: column
      anchors.fill: parent
      spacing: Style.space(12)

      // Active player, in full, over an animated sound-wave
      // background: bars spanning the header width dance while it
      // plays and settle to a low strip when paused (synced to play
      // state, not measured levels — PipeWire exposes no per-stream
      // level to QML). Hidden for call tabs.
      Item {
        visible: root.mediaVisible
        width: parent.width
        height: headerColumn.implicitHeight

        Item {
          id: waveBg
          visible: !ActivityModel.isCallTab(root.media)
          anchors.fill: parent
          clip: true

          property real phase: 0
          // Loudest live peak among the header player's playback
          // streams (real PipeWire levels when a stream could be
          // matched; the bar pattern still animates decoratively,
          // scaled by this energy). Instantaneous peaks of mastered
          // music sit at ~1.0 constantly, so energy follows a musical
          // envelope instead: instant attack, ~0.3s decay — quiet
          // passages read low, loud ones tall. Paused always settles.
          property real peakLevel: 0
          property real smoothedLevel: 0
          readonly property bool hasLiveNode: peakMonitors.count > 0
          property real energy: root.media && root.media.isPlaying
            ? (hasLiveNode ? Math.min(1, smoothedLevel * 1.45) : 1) : 0

          Behavior on energy {
            NumberAnimation { duration: Style.duration(120); easing.type: Easing.OutCubic }
          }

          function recomputePeak() {
            var level = 0
            for (var i = 0; i < peakMonitors.count; i++) {
              var mon = peakMonitors.itemAt(i)
              if (mon) level = Math.max(level, mon.peak || 0)
            }
            peakLevel = level
            if (level > smoothedLevel) smoothedLevel = level
          }

          Timer {
            interval: 33
            repeat: true
            running: waveBg.visible && popup.visible && !Style.reduceMotion
            onTriggered: {
              waveBg.phase += 0.2
              waveBg.smoothedLevel *= 0.92
            }
          }

          Repeater {
            id: peakMonitors
            model: root.service ? root.service.playbackNodesForPlayer(root.media) : []
            onCountChanged: waveBg.recomputePeak()

            Item {
              required property var modelData
              property alias peak: mon.peak

              PwNodePeakMonitor {
                id: mon
                node: modelData
                enabled: waveBg.visible && popup.visible
                onPeakChanged: waveBg.recomputePeak()
              }
            }
          }

          Repeater {
            model: Math.max(9, Math.floor(waveBg.width / (Style.space(4) + Style.space(3))))

            Rectangle {
              required property int index
              width: Style.space(4)
              radius: width / 2
              color: Commons.Color.accent
              opacity: 0.20
              x: index * (Style.space(4) + Style.space(3))
              y: waveBg.height - height
              height: waveBg.height * (0.10 + 0.85 * waveBg.energy
                * Math.abs(Math.sin(waveBg.phase * (1 + index * 0.07) + index * 0.9)))
            }
          }
        }

        Column {
          id: headerColumn
          width: parent.width
          spacing: Style.space(8)

        Row {
          spacing: Style.space(12)
          width: parent.width

          BorderSurface {
            width: Style.space(72)
            height: Style.space(72)
            radius: Style.spacing.labelGap
            color: Style.normalFillFor(root.fgCol, Commons.Color.accent)
            borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

            // The app/site icon sits behind the artwork so a failed or
            // expired art URL still shows the player's own logo, and
            // the glyph only remains when neither loads.
            Image {
              id: artFallbackImg
              anchors.fill: parent
              anchors.margins: Style.space(14)
              fillMode: Image.PreserveAspectFit
              smooth: true
              source: root.media ? (root.media.iconUrl ? root.media.iconUrl : root.playerIconUrl(root.media)) : ""
              visible: status === Image.Ready && albumArt.status !== Image.Ready
            }

            // Decode the art at the size it is drawn, and only while the
            // sheet is visible (same rule as omarchy.media's popup).
            SizedImage {
              id: albumArt
              anchors.fill: parent
              anchors.margins: Style.space(2)
              crop: true
              url: popup.visible && root.media && (root.media.artUrl || root.media.iconUrl)
                ? (root.media.artUrl || root.media.iconUrl) : ""
              visible: String(url) !== ""
            }

            Text {
              textFormat: Text.PlainText
              anchors.centerIn: parent
              visible: albumArt.status !== Image.Ready && artFallbackImg.status !== Image.Ready
              text: "󰝚"
              color: root.fgCol
              font.family: root.fontFam
              font.pixelSize: Style.font.displayLarge
            }

          }

          Column {
            spacing: Style.space(3)
            width: parent.width - Style.space(84)

            Row {
              spacing: Style.space(6)
              width: parent.width

              Rectangle {
                anchors.verticalCenter: parent.verticalCenter
                width: stateChip.implicitWidth + Style.space(10)
                height: Style.space(16)
                radius: height / 2
                color: root.media && root.media.isPlaying
                  ? Commons.Color.accent : "transparent"
                border.width: root.media && root.media.isPlaying ? 0 : 1
                border.color: Qt.darker(Commons.Color.popups.text, 1.4)

                Text {
                  id: stateChip
                  textFormat: Text.PlainText
                  anchors.centerIn: parent
                  text: root.media && root.media.isPlaying
                    ? strings.t("activity.state.playing") : strings.t("activity.state.paused")
                  color: root.media && root.media.isPlaying
                    ? Commons.Color.popups.background : Commons.Color.popups.text
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  font.bold: true
                }
              }

              Text {
                textFormat: Text.PlainText
                anchors.verticalCenter: parent.verticalCenter
                text: root.media && root.media.appLabel ? root.media.appLabel : ""
                color: Qt.darker(Commons.Color.popups.text, 1.3)
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                elide: Text.ElideRight
                width: parent.width - stateChip.implicitWidth - Style.space(20)
                visible: text !== ""
              }
            }

            Text {
              textFormat: Text.PlainText
              text: root.media && root.media.title ? root.media.title : ""
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.subtitle
              font.bold: true
              elide: Text.ElideRight
              width: parent.width
              visible: text !== ""
            }

            Text {
              textFormat: Text.PlainText
              text: root.media && root.media.artist ? root.media.artist : ""
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              elide: Text.ElideRight
              width: parent.width
              visible: text !== ""
            }

            Text {
              textFormat: Text.PlainText
              text: root.media && root.media.album ? root.media.album : ""
              color: Qt.darker(Commons.Color.popups.text, 1.5)
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
              elide: Text.ElideRight
              width: parent.width
              visible: text !== ""
            }
          }
        }

        Row {
          visible: !(root.media && ActivityModel.isCallTab(root.media))
          anchors.horizontalCenter: parent.horizontalCenter
          spacing: Style.space(6)
          LayoutMirroring.enabled: false
          LayoutMirroring.childrenInherit: true

          // Vertically centered: the play button is taller (larger
          // icon), and an unanchored Row child would top-align the
          // shorter prev/next buttons, leaving play sitting lower.
          Button {
            anchors.verticalCenter: parent.verticalCenter
            iconText: "󰒮"
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.controlPaddingX
            verticalPadding: Style.spacing.controlPaddingY
            enabled: root.service !== null && root.transportSource !== null && root.transportSource.canGoPrevious === true
            opacity: enabled ? 1.0 : 0.4
            onClicked: if (root.service && root.media) root.service.mediaAction("previous", root.transportKeyForActive())
          }

          Button {
            anchors.verticalCenter: parent.verticalCenter
            iconText: root.media && root.media.isPlaying ? "󰏤" : "󰐊"
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.panelGap
            verticalPadding: Style.spacing.controlPaddingY
            iconSize: Style.font.iconLarge
            enabled: root.service !== null && root.transportSource !== null
              && (root.transportSource.canTogglePlaying === true || root.transportSource.canPlay === true || root.transportSource.canPause === true)
            opacity: enabled ? 1.0 : 0.4
            onClicked: if (root.service && root.media) root.service.mediaAction("playPause", root.transportKeyForActive())
          }

          Button {
            anchors.verticalCenter: parent.verticalCenter
            iconText: "󰒭"
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.controlPaddingX
            verticalPadding: Style.spacing.controlPaddingY
            enabled: root.service !== null && root.transportSource !== null && root.transportSource.canGoNext === true
            opacity: enabled ? 1.0 : 0.4
            onClicked: if (root.service && root.media) root.service.mediaAction("next", root.transportKeyForActive())
          }
        }

        // A call tab gets call controls instead of media transport:
        // microphone (the system source, reliable in every call) and
        // camera (the extension clicks this tab's own camera button).
        Row {
          visible: root.media && ActivityModel.isCallTab(root.media)
          anchors.horizontalCenter: parent.horizontalCenter
          spacing: Style.space(6)

          Button {
            anchors.verticalCenter: parent.verticalCenter
            iconText: root.service && root.service.micMuted ? "󰍭" : "󰍬"
            tooltipText: root.service && root.service.micMuted
              ? strings.t("activity.unmuteMic") : strings.t("activity.muteMic")
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.panelGap
            verticalPadding: Style.spacing.controlPaddingY
            iconSize: Style.font.iconLarge
            enabled: root.service !== null
            onClicked: if (root.service) root.service.toggleMicMute()
          }

          Button {
            anchors.verticalCenter: parent.verticalCenter
            iconText: root.transportSource && root.transportSource.cameraOn === false ? "󰕨" : "󰄀"
            tooltipText: strings.t("activity.toggleCamera")
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.panelGap
            verticalPadding: Style.spacing.controlPaddingY
            iconSize: Style.font.iconLarge
            enabled: root.service !== null && root.transportSource !== null
              && root.transportSource.canToggleCamera === true
            opacity: enabled ? 1.0 : 0.4
            onClicked: if (root.service && root.media)
              root.service.mediaAction("toggleCamera", root.transportKeyForActive())
          }
        }

        Text {
          visible: root.media && ActivityModel.isCallTab(root.media)
            && (root.transportSource === null
              || root.transportSource.canToggleCamera !== true)
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: strings.t("activity.callCameraUnavailable")
          color: Qt.darker(Commons.Color.popups.text, 1.35)
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }

        // A tab whose extension build cannot drive it (display-only)
        // gets an explanation instead of dead buttons that look broken.
        Text {
          visible: root.media && root.media.isTab === true
            && !ActivityModel.isCallTab(root.media)
            && (root.transportSource === null
              || (root.transportSource.canTogglePlaying !== true
                && root.transportSource.canPlay !== true
                && root.transportSource.canPause !== true))
          width: parent.width
          horizontalAlignment: Text.AlignHCenter
          textFormat: Text.PlainText
          text: strings.t("activity.tabTransportUnavailable")
          color: Qt.darker(Commons.Color.popups.text, 1.35)
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }
        }
      }

      // Every other running player (and the active one, highlighted),
      // each with its own transport controls. Clicking a row follows
      // that player in the header; dragging a row reorders it, and the
      // list scrolls when there are more players than fit.
      Column {
        visible: root.playerCount > 1
        width: parent.width
        spacing: Style.space(6)

        SectionTitle {
          label: strings.tn("activity.players.title", root.playerCount)
            .arg(Commons.I18n.formatNumber(root.playerCount))
        }

        Flickable {
          id: playerFlick
          width: parent.width
          height: Math.min(rowsColumn.implicitHeight, Style.space(232))
          contentWidth: width
          contentHeight: rowsColumn.implicitHeight
          clip: true
          boundsBehavior: Flickable.StopAtBounds
          interactive: !dragActive
          focus: popup.visible

          // NOTE: no attached ScrollBar here — as a Controls child it
          // takes the Flickable's focus scope and swallows arrow keys
          // (verified: with it, the list's Keys handler never fires).
          // The custom thumb below matches the panel look without
          // participating in focus.

          property int cursorIndex: 0
          property int dragTargetIndex: 0
          property bool dragActive: false
          property Item activeDragRow: null
          // True only while the keyboard is driving the cursor, so
          // the cursor outline doesn't linger after mouse drags.
          property bool keyboardCursor: false
          readonly property int rowStep: Style.space(52) + Style.space(6)

          // Safety net for the insertion line: if a release is ever
          // missed (delegate churn during commit, cancelled grab),
          // clear dragActive as soon as no row is actually dragging.
          Timer {
            interval: 120
            repeat: true
            running: playerFlick.dragActive
            onTriggered: {
              if (!playerFlick.activeDragRow || !playerFlick.activeDragRow.dragging) {
                playerFlick.dragActive = false
                playerFlick.activeDragRow = null
              }
            }
          }

          function ensureCursorVisible() {
            var top = cursorIndex * rowStep
            var bottom = top + Style.space(52)
            if (top < contentY) contentY = top
            else if (bottom > contentY + height) contentY = bottom - height
          }

          Connections {
            target: popup
            function onVisibleChanged() {
              if (!popup.visible) return
              playerFlick.cursorIndex = 0
              for (var i = 0; i < root.visiblePlayers.length; i++) {
                if (root.media && root.visiblePlayers[i].key === root.media.key) {
                  playerFlick.cursorIndex = i
                  break
                }
              }
              playerFlick.ensureCursorVisible()
            }
          }

          Keys.priority: Keys.BeforeItem
          Keys.onPressed: function(event) {
            playerFlick.keyboardCursor = true
            var count = root.visiblePlayers.length
            if (count === 0) return
            var dir = 0
            if (event.key === Qt.Key_Down) dir = 1
            else if (event.key === Qt.Key_Up) dir = -1
            else if (event.key === Qt.Key_Escape) {
              root.popupOpen = false
              event.accepted = true
              return
            } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter
              || event.key === Qt.Key_Space) {
              var selected = root.visiblePlayers[playerFlick.cursorIndex]
              if (selected && root.service) root.service.selectPlayer(selected.key)
              event.accepted = true
              return
            } else return
            var current = root.visiblePlayers[playerFlick.cursorIndex]
            if ((event.modifiers & (Qt.AltModifier | Qt.ControlModifier | Qt.MetaModifier))
              && current && root.service) {
              // Alt/Ctrl+arrows move the card itself; the cursor follows it.
              var moved = dir > 0 ? root.service.movePlayerDown(current.key)
                : root.service.movePlayerUp(current.key)
              if (moved) {
                playerFlick.cursorIndex = Math.max(0, Math.min(count - 1,
                  playerFlick.cursorIndex + dir))
                playerFlick.ensureCursorVisible()
              }
            } else {
              playerFlick.cursorIndex = Math.max(0, Math.min(count - 1,
                playerFlick.cursorIndex + dir))
              playerFlick.ensureCursorVisible()
            }
            event.accepted = true
          }

          Column {
            id: rowsColumn
            width: parent.width
            spacing: Style.space(6)

        Repeater {
          model: root.visiblePlayers

          BorderSurface {
            id: playerRow
            required property var modelData
            required property int index

            readonly property bool selected: root.media !== null && modelData.key === root.media.key
            // Tabs get transport like every other player when their
            // extension build can drive them; older builds stay
            // display-only (no buttons at all, not dead ones). Call
            // tabs always show their row controls: the mic button is
            // a system toggle that needs no tab capability, and the
            // camera button enables itself when the tab reports one.
            readonly property bool showTransport: modelData.isTab !== true
              || modelData.canTogglePlaying === true || modelData.canPlay === true
              || modelData.canPause === true || modelData.canToggleCamera === true
              || ActivityModel.isCallTab(modelData)
            readonly property bool cursorRow: playerFlick.keyboardCursor
              && playerFlick.cursorIndex === index

            // Drag state: the card follows the pointer via transform
            // (layout slot unchanged) and commits on release.
            property real dragOffset: 0
            property bool dragging: false
            transform: Translate { y: playerRow.dragging ? playerRow.dragOffset : 0 }

            width: parent.width
            height: Style.space(52)
            radius: Style.spacing.labelGap
            color: selected ? Style.selectedFillFor(root.fgCol, Commons.Color.accent)
              : (rowMouse.containsMouse || dragging ? Style.hoverFillFor(root.fgCol, Commons.Color.accent) : "transparent")
            borderSpec: selected ? Border.controlSpec("normal", root.fgCol, Commons.Color.accent)
              : (cursorRow ? Border.controlSpec("hover-cursor", root.fgCol, Commons.Color.accent)
                : Border.none())

            // One MouseArea owns press/move/release on the card body:
            // hover + click-select + drag, with no handler-arbitration
            // surprises (a DragHandler here never activates — this
            // MouseArea's exclusive grab starves it, verified by
            // instrumentation; mouse.sceneY is undefined in this Qt
            // build, which killed the first manual attempt). Drag
            // distance is computed transform-corrected: the reported
            // local y already has the applied Translate subtracted,
            // so true pointer travel = mouse.y + dragOffset - pressY
            // (exact 1:1; naive delta accumulation moves the card at
            // half speed). Buttons on top keep presses that start on
            // them; preventStealing stops the Flickable from flicking
            // the list instead (wheel/scrollbar scroll).
            MouseArea {
              id: rowMouse
              anchors.fill: parent
              hoverEnabled: true
              preventStealing: true
              cursorShape: playerRow.dragging ? Qt.ClosedHandCursor : Qt.PointingHandCursor
              property real pressY: 0

              onPressed: function(mouse) {
                pressY = mouse.y
                playerRow.dragging = false
                playerRow.dragOffset = 0
                playerFlick.cursorIndex = playerRow.index
                playerFlick.keyboardCursor = false
                playerFlick.forceActiveFocus()
              }
              onPositionChanged: function(mouse) {
                if (!(mouse.buttons & Qt.LeftButton)) return
                var total = mouse.y + playerRow.dragOffset - pressY
                playerRow.dragOffset = total
                if (!playerRow.dragging) {
                  if (Math.abs(total) <= Style.space(8)) return
                  playerRow.dragging = true
                  playerRow.z = 10
                  playerFlick.dragActive = true
                  playerFlick.activeDragRow = playerRow
                  playerFlick.dragTargetIndex = playerRow.index
                }
                var center = playerRow.index * playerFlick.rowStep
                  + Style.space(26) + total
                playerFlick.dragTargetIndex = Math.max(0, Math.min(
                  root.visiblePlayers.length - 1,
                  Math.floor(center / playerFlick.rowStep)))
              }
              onReleased: {
                if (playerRow.dragging && root.service) {
                  root.service.movePlayerTo(playerRow.modelData.key, playerFlick.dragTargetIndex)
                  // The release click must not also select the row.
                  root.suppressRowClickUntil = Date.now() + 400
                }
                // Unconditional reset: the insertion line must never
                // outlive the drag, whatever path release took.
                playerRow.dragging = false
                playerRow.dragOffset = 0
                playerRow.z = 0
                playerFlick.dragActive = false
                if (playerFlick.activeDragRow === playerRow)
                  playerFlick.activeDragRow = null
              }
              onCanceled: {
                playerRow.dragging = false
                playerRow.dragOffset = 0
                playerRow.z = 0
                playerFlick.dragActive = false
                if (playerFlick.activeDragRow === playerRow)
                  playerFlick.activeDragRow = null
              }
              onClicked: {
                if (Date.now() > root.suppressRowClickUntil && root.service)
                  root.service.selectPlayer(playerRow.modelData.key)
              }
            }

            // Anchored (not Row-laid-out) so the button group's right
            // edge aligns across rows structurally: call and media
            // controls both pin to the right margin, texts stretch
            // between tile and buttons.
            Item {
              anchors.left: parent.left
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              anchors.leftMargin: sourceRowBorderLeft + Style.space(7)
              anchors.rightMargin: sourceRowBorderLeft + Style.space(7)
              height: parent.height

              PlayerTile {
                id: playerTileInst
                anchors.left: parent.left
                anchors.verticalCenter: parent.verticalCenter
                player: playerRow.modelData
                opacity: playerRow.modelData.isPlaying ? 1 : 0.55
              }

              Column {
                anchors.left: playerTileInst.right
                anchors.leftMargin: Style.space(10)
                anchors.right: btnGroup.left
                anchors.rightMargin: Style.space(10)
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(1)

                Text {
                  textFormat: Text.PlainText
                  text: modelData.title ? modelData.title : strings.t("activity.unknownApp")
                  color: Commons.Color.popups.text
                  font.family: Style.font.family
                  font.pixelSize: Style.font.bodySmall
                  font.bold: playerRow.selected
                  elide: Text.ElideRight
                  width: parent.width
                }

                Text {
                  textFormat: Text.PlainText
                  text: modelData.artist
                    ? modelData.artist + " \u00b7 " + (modelData.appLabel || "")
                    : (modelData.appLabel || "")
                  color: Qt.darker(Commons.Color.popups.text, 1.35)
                  font.family: Style.font.family
                  font.pixelSize: Style.font.caption
                  elide: Text.ElideRight
                  width: parent.width
                  visible: text !== ""
                }
              }

              Item {
                id: btnGroup
                anchors.right: parent.right
                anchors.verticalCenter: parent.verticalCenter
                width: callBtnRow.visible ? callBtnRow.implicitWidth : mediaBtnRow.implicitWidth
                height: callBtnRow.visible ? callBtnRow.implicitHeight : mediaBtnRow.implicitHeight

              // Call tabs get mic (system) + camera (this tab) controls
              // in place of media transport.
              Row {
                id: callBtnRow
                spacing: Style.space(2)
                visible: playerRow.showTransport && ActivityModel.isCallTab(playerRow.modelData)
                LayoutMirroring.enabled: false
                LayoutMirroring.childrenInherit: true

                Button {
                  iconText: root.service && root.service.micMuted ? "󰍭" : "󰍬"
                  tooltipText: root.service && root.service.micMuted
                    ? strings.t("activity.unmuteMic") : strings.t("activity.muteMic")
                  foreground: Commons.Color.popups.text
                  horizontalPadding: Style.space(5)
                  verticalPadding: Style.space(5)
                  enabled: root.service !== null
                  onClicked: if (root.service) root.service.toggleMicMute()
                }

                Button {
                  iconText: playerRow.modelData.cameraOn === false ? "󰕨" : "󰄀"
                  tooltipText: strings.t("activity.toggleCamera")
                  foreground: Commons.Color.popups.text
                  horizontalPadding: Style.space(5)
                  verticalPadding: Style.space(5)
                  enabled: root.service !== null && playerRow.modelData.canToggleCamera === true
                  opacity: enabled ? 1.0 : 0.35
                  onClicked: if (root.service)
                    root.service.mediaAction("toggleCamera", playerRow.modelData.key)
                }
              }

              Row {
                id: mediaBtnRow
                spacing: Style.space(2)
                visible: playerRow.showTransport && !ActivityModel.isCallTab(playerRow.modelData)
                LayoutMirroring.enabled: false
                LayoutMirroring.childrenInherit: true

                Button {
                  iconText: "󰒮"
                  foreground: Commons.Color.popups.text
                  horizontalPadding: Style.space(5)
                  verticalPadding: Style.space(5)
                  enabled: root.service !== null && playerRow.modelData.canGoPrevious === true
                  opacity: enabled ? 1.0 : 0.35
                  onClicked: if (root.service) root.service.mediaAction("previous", playerRow.modelData.key)
                }

                Button {
                  iconText: playerRow.modelData.isPlaying ? "󰏤" : "󰐊"
                  foreground: Commons.Color.popups.text
                  horizontalPadding: Style.space(5)
                  verticalPadding: Style.space(5)
                  enabled: root.service !== null
                    && (playerRow.modelData.canTogglePlaying === true || playerRow.modelData.canPlay === true || playerRow.modelData.canPause === true)
                  opacity: enabled ? 1.0 : 0.35
                  onClicked: if (root.service) root.service.mediaAction("playPause", playerRow.modelData.key)
                }

                Button {
                  iconText: "󰒭"
                  foreground: Commons.Color.popups.text
                  horizontalPadding: Style.space(5)
                  verticalPadding: Style.space(5)
                  enabled: root.service !== null && playerRow.modelData.canGoNext === true
                  opacity: enabled ? 1.0 : 0.35
                  onClicked: if (root.service) root.service.mediaAction("next", playerRow.modelData.key)
                }
              }
              }
            }

            readonly property real sourceRowBorderLeft: borderLeft
          }
        }
          }

          // Insertion line shown while a card is being dragged.
          Rectangle {
            visible: playerFlick.dragActive
            x: 0
            y: playerFlick.dragTargetIndex * playerFlick.rowStep - Style.space(3)
            width: parent.width
            height: Math.max(2, Style.space(2))
            radius: height / 2
            color: Commons.Color.accent
          }

          // Proportional scrollbar thumb (only when the list overflows).
          Rectangle {
            visible: playerFlick.contentHeight > playerFlick.height + 1
            anchors.right: parent.right
            anchors.rightMargin: Style.space(3)
            anchors.top: parent.top
            anchors.topMargin: playerFlick.contentHeight > 0
              ? playerFlick.contentY * playerFlick.height / playerFlick.contentHeight
              : 0
            width: Math.max(3, Style.space(4))
            height: Math.max(Style.space(24),
              playerFlick.height * playerFlick.height
                / Math.max(1, playerFlick.contentHeight))
            radius: width / 2
            color: Commons.Color.popups.text
            opacity: 0.35
          }

        }
      }

      PanelSeparator {
        visible: root.mediaVisible && root.captureVisible
        foreground: Commons.Color.popups.text
      }

      // Microphone
      Column {
        visible: root.micVisible
        width: parent.width
        spacing: Style.space(6)

        SectionTitle { label: strings.t("activity.microphone.title") }

        Row {
          width: parent.width
          spacing: Style.space(10)

          BorderSurface {
            anchors.verticalCenter: parent.verticalCenter
            width: Style.space(38)
            height: Style.space(38)
            radius: Style.spacing.labelGap
            color: Style.normalFillFor(root.fgCol, Commons.Color.accent)
            borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

            Text {
              textFormat: Text.PlainText
              anchors.centerIn: parent
              text: root.mic && root.mic.live ? "󰍬" : "󰍭"
              color: root.mic && root.mic.live ? root.urgentCol : Qt.darker(root.fgCol, 1.4)
              font.family: root.fontFam
              font.pixelSize: Style.font.subtitle
            }
          }

          Column {
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - Style.space(48) - muteMicButton.implicitWidth - Style.space(10)
            spacing: Style.space(1)

            Text {
              textFormat: Text.PlainText
              text: root.mic && root.mic.live ? strings.t("activity.live") : strings.t("activity.muted")
              color: root.mic && root.mic.live ? root.urgentCol : Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              font.bold: true
              elide: Text.ElideRight
              width: parent.width
            }

            Text {
              textFormat: Text.PlainText
              text: root.mic && root.mic.apps && root.mic.apps.length > 0
                ? root.mic.apps.join(", ") : strings.t("activity.unknownApp")
              color: Qt.darker(Commons.Color.popups.text, 1.3)
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
              elide: Text.ElideRight
              width: parent.width
            }
          }

          Button {
            id: muteMicButton
            anchors.verticalCenter: parent.verticalCenter
            text: root.service && root.service.micMuted
              ? strings.t("activity.unmuteMic") : strings.t("activity.muteMic")
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.controlPaddingX
            verticalPadding: Style.spacing.controlPaddingY
            enabled: root.service !== null
            onClicked: if (root.service) root.service.toggleMicMute()
          }
        }
      }

      PanelSeparator {
        visible: root.micVisible && (root.cameraVisible || root.recordingVisible)
        foreground: Commons.Color.popups.text
      }

      // Camera
      Column {
        visible: root.cameraVisible
        width: parent.width
        spacing: Style.space(6)

        SectionTitle { label: strings.t("activity.camera.title") }

        Repeater {
          model: root.cameraUsers

          Row {
            required property var modelData
            width: parent.width
            spacing: Style.space(10)

            BorderSurface {
              anchors.verticalCenter: parent.verticalCenter
              width: Style.space(38)
              height: Style.space(38)
              radius: Style.spacing.labelGap
              color: Style.normalFillFor(root.fgCol, Commons.Color.accent)
              borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

              Text {
                textFormat: Text.PlainText
                anchors.centerIn: parent
                text: "󰄀"
                color: root.urgentCol
                font.family: root.fontFam
                font.pixelSize: Style.font.subtitle
              }
            }

            Column {
              anchors.verticalCenter: parent.verticalCenter
              width: parent.width - Style.space(48)
              spacing: Style.space(1)

              Text {
                textFormat: Text.PlainText
                text: modelData.app !== "" ? modelData.app : strings.t("activity.unknownApp")
                color: Commons.Color.popups.text
                font.family: Style.font.family
                font.pixelSize: Style.font.bodySmall
                font.bold: true
                elide: Text.ElideRight
                width: parent.width
              }

              Text {
                textFormat: Text.PlainText
                text: modelData.device
                color: Qt.darker(Commons.Color.popups.text, 1.3)
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                elide: Text.ElideRight
                width: parent.width
                visible: text !== ""
              }
            }
          }
        }
      }

      PanelSeparator {
        visible: (root.micVisible || root.cameraVisible) && root.recordingVisible
        foreground: Commons.Color.popups.text
      }

      // Screen recording
      Column {
        visible: root.recordingVisible
        width: parent.width
        spacing: Style.space(6)

        SectionTitle { label: strings.t("activity.recording.title") }

        Row {
          width: parent.width
          spacing: Style.space(10)

          BorderSurface {
            anchors.verticalCenter: parent.verticalCenter
            width: Style.space(38)
            height: Style.space(38)
            radius: Style.spacing.labelGap
            color: Style.normalFillFor(root.fgCol, Commons.Color.accent)
            borderSpec: Border.controlSpec("normal", root.fgCol, Commons.Color.accent)

            Text {
              textFormat: Text.PlainText
              anchors.centerIn: parent
              text: "󰻂"
              color: root.urgentCol
              font.family: root.fontFam
              font.pixelSize: Style.font.subtitle
            }
          }

          Column {
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - Style.space(48) - stopRecButton.implicitWidth - Style.space(10)
            spacing: Style.space(1)

            Text {
              textFormat: Text.PlainText
              text: strings.t("activity.live")
              color: root.urgentCol
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              font.bold: true
              elide: Text.ElideRight
              width: parent.width
            }

          }

          Button {
            id: stopRecButton
            anchors.verticalCenter: parent.verticalCenter
            text: strings.t("activity.stopRecording")
            foreground: Commons.Color.popups.text
            horizontalPadding: Style.spacing.controlPaddingX
            verticalPadding: Style.spacing.controlPaddingY
            enabled: root.service !== null
            onClicked: if (root.service) root.service.stopRecording()
          }
        }
      }
    }
  }
}
