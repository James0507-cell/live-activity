// Reports this tab's media-session state to the Live Activity bridge
// and executes transport commands for this tab (play/pause/next/
// previous) relayed back through the bridge reply. Only metadata
// leaves the page: title, artist, artwork/favicon URLs, hostname,
// whether media is playing, and which transport actions this page
// supports. Polled at 1 Hz; a message is sent when something changed
// (plus a 2 s heartbeat so the bridge can expire tabs of closed
// pages; transport commands normally arrive pushed over the native
// port, with this heartbeat as the fallback path).
(() => {
  // Versioned guard: reloading/updating the extension orphans the old
  // content script in already-open tabs (its chrome.* calls start
  // failing), and the background worker re-injects this file into
  // those tabs via chrome.scripting — the version check lets the new
  // copy take over instead of being kept out by the orphan's flag.
  if (window.__liveActivityTabReporter === "1.19.0") return;
  window.__liveActivityTabReporter = "1.19.0";

  let sessionId = null;
  try {
    sessionId = sessionStorage.getItem("live-activity-session");
    if (!sessionId) {
      sessionId = Math.random().toString(36).slice(2) + Date.now().toString(36);
      sessionStorage.setItem("live-activity-session", sessionId);
    }
  } catch (e) {
    sessionId = Math.random().toString(36).slice(2) + Date.now().toString(36);
  }

  const abs = (value) => {
    if (!value) return "";
    try { return new URL(value, location.href).href; } catch (e) { return ""; }
  };

  // The video id lets the bridge derive YouTube's fixed unsigned
  // thumbnail URL, which (unlike the signed MediaSession artwork) never
  // expires. Read from the live URL each poll so SPA navigations count.
  const youtubeVideoId = () => {
    try {
      const url = new URL(location.href);
      let id = "";
      if (url.hostname === "youtu.be") {
        id = url.pathname.split("/").filter(Boolean)[0] || "";
      } else if (/(^|\.)youtube\.com$/.test(url.hostname)) {
        id = url.searchParams.get("v") || "";
        if (!id) {
          const segments = url.pathname.split("/").filter(Boolean);
          if (["shorts", "live", "embed", "v"].includes(segments[0])) id = segments[1] || "";
        }
      }
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : "";
    } catch (e) { return ""; }
  };

  // Deep query piercing shadow roots (Reddit's shreddit player and
  // several embedded players live in shadow DOM, invisible to a
  // plain querySelectorAll). Node-visit capped for huge feeds — the
  // cap must stay well above heavy apps' DOM sizes (Teams-class
  // pages exceed 20k nodes before their player subtree), and the
  // walk is cached for a few seconds since collect() runs at 1 Hz.
  const deepStats = { visited: 0, light: 0 };
  const deepQueryAll = (selector) => {
    const out = [];
    let visited = 0;
    const visit = (root, isDocument) => {
      if (!root || visited > 120000) return;
      const found = root.querySelectorAll(selector);
      if (isDocument) deepStats.light = found.length;
      found.forEach((el) => out.push(el));
      root.querySelectorAll("*").forEach((el) => {
        visited++;
        if (visited > 120000) return;
        if (el.shadowRoot) visit(el.shadowRoot, false);
      });
    };
    visit(document, true);
    deepStats.visited = visited;
    return out;
  };

  let mediaCache = { at: 0, els: [] };
  const mediaElements = () => {
    const now = Date.now();
    if (now - mediaCache.at < 3000) return mediaCache.els;
    const els = deepQueryAll("audio, video");
    mediaCache = { at: now, els };
    return els;
  };

  const buttonLabel = (b) =>
    ((b.getAttribute("aria-label") || "") + " " + (b.title || "")).trim().toLowerCase();

  // Visible button (or role=button — Facebook's controls are divs)
  // whose label matches, or null. Used for call-tab camera toggles
  // and as a play fallback on sites with custom players.
  const labeledButton = (pattern) => deepQueryAll("button, [role='button']").find((b) =>
    pattern.test(buttonLabel(b)) && b.getClientRects().length > 0) || null;

  // Click the visible Play button nearest the reference element (the
  // top-ranked media element, i.e. the player being looked at).
  const clickPlayButton = (referenceEl) => {
    const candidates = deepQueryAll("button, [role='button']").filter((b) =>
      /^play(\s|\(|$)/.test(buttonLabel(b)) && b.getClientRects().length > 0);
    if (candidates.length === 0) return false;
    let best = candidates[0];
    if (referenceEl) {
      try {
        const r = referenceEl.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        let bestDistance = Infinity;
        for (const b of candidates) {
          const br = b.getBoundingClientRect();
          const distance = Math.hypot(br.left + br.width / 2 - cx, br.top + br.height / 2 - cy);
          if (distance < bestDistance) { bestDistance = distance; best = b; }
        }
      } catch (e) { /* detached element: keep the first candidate */ }
    }
    best.click();
    return true;
  };

  const cameraButton = () => labeledButton(
    /turn (on|off) (your )?(camera|video)|start (camera|video)|stop (camera|video)|camera (on|off)|video (on|off)/);

  // On/off state of that button (null when the site doesn't say):
  // aria-pressed (on the button or a descendant) wins, then the
  // action/state the label offers — "Turn off camera" means it is
  // currently on, "Turn on camera" means off; state-named labels
  // ("Camera off") mean the state itself.
  const cameraStateOf = (button) => {
    if (!button) return null;
    // Only the button's own aria-pressed is authoritative — a
    // descendant toggle's pressed state is unrelated (observed
    // inverting Teams, whose label logic must win instead).
    const pressed = button.getAttribute("aria-pressed");
    if (pressed === "true") return true;
    if (pressed === "false") return false;
    const texts = [buttonLabel(button), (button.textContent || "").trim().toLowerCase().slice(0, 60)];
    button.querySelectorAll("[aria-label], [title]").forEach((el) => {
      texts.push(((el.getAttribute("aria-label") || el.getAttribute("title") || "")).toLowerCase());
    });
    const joined = texts.join(" ");
    // Action-oriented labels first ("Turn off camera" /
    // "Turn camera off" = currently on; "Turn on …" = currently off),
    // then state-named ones ("Camera off").
    if (/turn (?:\w+\s+)?off|stop/.test(joined)) return true;
    if (/turn (?:\w+\s+)?on|start/.test(joined)) return false;
    if (/\bcamera on\b|\bvideo on\b/.test(joined)) return true;
    if (/\bcamera off\b|\bvideo off\b/.test(joined)) return false;
    return null;
  };

  // Diagnostic snapshot of the camera button's identifying attrs,
  // reported (sanitized, truncated) so state-detection gaps are
  // answerable from tabs.json instead of guessing at site DOM.
  const cameraButtonDebug = (button) => {
    if (!button) return "";
    const parts = [
      "aria=" + (button.getAttribute("aria-label") || ""),
      "pressed=" + (button.getAttribute("aria-pressed") || ""),
      "title=" + (button.getAttribute("title") || ""),
      "text=" + (button.textContent || "").trim().slice(0, 40),
      "cls=" + String(button.className && button.className.baseVal !== undefined
        ? button.className.baseVal : button.className || "").slice(0, 60)
    ];
    return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
  };

  const clickLabeled = (exact) => {
    const button = labeledButton(new RegExp("^" + exact + "$"));
    if (button) { button.click(); return true; }
    return false;
  };

  // Relevance of a media element: the one a person is looking at
  // (in the viewport, audible, larger) ranks first — feeds like X
  // carry many muted preview elements around the visible player, and
  // a playing preview must not hijack play/pause from the main
  // player (e.g. Twitch browse pages). Deliberately no "is playing"
  // bonus: the primary element is chosen by relevance alone, then
  // its own paused/playing state decides the toggle direction.
  const mediaScore = (el) => {
    let score = 0;
    if (!el.muted && el.volume > 0) score += 2;
    try {
      const r = el.getBoundingClientRect();
      const inView = r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0
        && r.top < window.innerHeight && r.left < window.innerWidth;
      if (inView) score += 4;
      score += Math.min(3, (r.width * r.height) / 150000);
    } catch (e) { /* detached element: keep base score */ }
    return score;
  };

  let everPlayed = false;

  // YouTube tabs list only while on an actual video page. Leaving
  // one (back to home/subscriptions/search via SPA navigation) exits
  // definitively — reported below as an immediate removal instead of
  // lingering on feed-preview elements. Playback continuing off-page
  // (miniplayer) still lists via the playing check in collect().
  const isYtHost = () => /(^|\.)youtube\.com$/.test(location.hostname)
    || location.hostname === "youtu.be";
  const isYtVideoPage = () => {
    if (location.hostname === "youtu.be") {
      return location.pathname.split("/").filter(Boolean).length > 0;
    }
    const path = location.pathname;
    return path === "/watch" || /^\/(shorts|live|embed|v|clip)\//.test(path);
  };
  let exitDefinitive = false;

  const collect = () => {
    exitDefinitive = false;
    const session = navigator.mediaSession || {};
    const metadata = session.metadata || null;
    const elements = mediaElements();
    const anyElement = elements.length > 0;
    const elementPlaying = elements.some((el) => !el.paused && !el.ended);

    let playing = null;
    if (session.playbackState === "playing") playing = true;
    else if (session.playbackState === "paused") playing = false;
    else if (anyElement) playing = elementPlaying;

    if (isYtHost() && !isYtVideoPage() && playing !== true) {
      exitDefinitive = true;
      return null;
    }

    // A media element counts as viewed when it is actually on screen
    // (in the viewport with content loaded or a poster): an opened,
    // paused video — a YouTube watch page, an article embed — stays
    // listed even if it never played. Off-screen poster-only
    // elements that never played don't create phantom entries.
    const viewed = elements.some((el) => {
      try {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0
          && r.top < window.innerHeight && r.left < window.innerWidth
          && !!(el.currentSrc || el.poster || el.readyState > 0 || el.duration > 0);
      } catch (e) { return false; }
    });

    // Only badge tabs where media actually happens: site metadata,
    // playback that has occurred in this page (now or earlier — a
    // paused-after-playing video stays listed), or a viewed element.
    // Exception: known call-app hosts showing call UI (their stage
    // video may live in a closed shadow root or an unreachable frame,
    // and with camera off the top frame may have no media at all) —
    // those report on call-button evidence so mic/camera controls
    // stay available for the whole call.
    const camBtn = cameraButton();
    const hostNow = location.hostname || "";
    const callHosts = ["teams.microsoft.com", "teams.cloud.microsoft", "meet.google.com",
      "zoom.us", "webex.com", "discord.com", "discordapp.com", "8x8.vc"];
    const isCallHost = callHosts.some((h) => hostNow === h || hostNow.endsWith("." + h));
    const callUi = isCallHost
      && (!!camBtn || !!labeledButton(/^(mute|unmute)\b/) || !!metadata);
    if (elementPlaying || playing === true) everPlayed = true;
    const hasMedia = !!metadata || (anyElement && (everPlayed || viewed)) || callUi;
    if (!hasMedia) return null;

    const artwork = metadata && metadata.artwork && metadata.artwork.length
      ? metadata.artwork[metadata.artwork.length - 1].src
      : "";
    const iconLink = document.querySelector('link[rel~="icon"]');
    const spotifyHost = /(^|\.)spotify\.com$/.test(location.hostname);
    const hasNextButton = !!document.querySelector(".ytp-next-button")
      || (spotifyHost && !!document.querySelector('button[aria-label="Next"]'));
    const hasPrevButton = spotifyHost
      && !!document.querySelector('button[aria-label="Previous"]');

    return {
      type: "tab-state",
      sessionId,
      present: true,
      title: (metadata && metadata.title) || document.title || "",
      artist: (metadata && metadata.artist) || "",
      hostname: location.hostname || "",
      videoId: youtubeVideoId(),
      faviconUrl: iconLink ? abs(iconLink.href) : "",
      artworkUrl: abs(artwork),
      playing: playing === true,
      canPlay: elements.length > 0 || !!document.querySelector(".ytp-play-button"),
      canNext: hasNextButton,
      canPrev: hasPrevButton,
      canCamera: !!camBtn,
      cameraOn: camBtn ? cameraStateOf(camBtn) : null,
      dbgCam: camBtn ? cameraButtonDebug(camBtn) : "",
      viewed,
      dbg: { nodes: deepStats.visited, light: deepStats.light, deep: elements.length }
    };
  };

  let lastSent = "";
  let lastSentAt = 0;
  let wasReported = false;
  let nullStreak = 0;
  const report = (force) => {
    const state = collect();
    if (!state) {
      // Media gone: remove right away on a definitive exit (leaving
      // a YouTube video page), or after two consecutive empty polls
      // elsewhere (SPA transitions can blink empty for a beat).
      nullStreak++;
      if (wasReported && (exitDefinitive || nullStreak >= 2)) {
        wasReported = false;
        nullStreak = 0;
        try {
          chrome.runtime.sendMessage(
            { type: "tab-state", sessionId, present: false },
            () => { void chrome.runtime.lastError; });
        } catch (e) { /* stay silent */ }
      }
      return;
    }
    nullStreak = 0;
    wasReported = true;
    const serialized = JSON.stringify(state);
    const now = Date.now();
    if (!force && serialized === lastSent && now - lastSentAt < 2000) return;
    lastSent = serialized;
    lastSentAt = now;
    try {
      // Content scripts cannot sendNativeMessage; the background
      // service worker relays to the native host.
      chrome.runtime.sendMessage(state, () => { void chrome.runtime.lastError; });
    } catch (e) { /* bridge absent: stay silent */ }
  };

  // Transport for this tab only. YouTube's own play button toggles
  // reliably (and handles its player state better than the bare media
  // element); everywhere else the media element(s) themselves are
  // played/paused — the same thing the tab's own UI would do. Play
  // tries elements in relevance order (visible/audible first) until
  // one actually starts, then falls back to a site Play button;
  // pause stops every playing element (feeds carry several).
  const executeCommand = async (action) => {
    const elements = mediaElements();
    const spotifyHost = /(^|\.)spotify\.com$/.test(location.hostname);
    // Facebook and Twitch drive their elements from their own player
    // engines: a bare element.play() is rejected (no src yet, or the
    // engine immediately re-pauses — the visible flicker). Their own
    // Play button is the reliable path there; everywhere else the
    // ranked element attempts come first.
    const siteButtonFirstHost = /(^|\.)twitch\.tv$/.test(location.hostname)
      || /(^|\.)facebook\.com$/.test(location.hostname);
    if (action === "playPause") {
      const ytPlay = document.querySelector(".ytp-play-button");
      const ranked = elements.slice().sort((a, b) => mediaScore(b) - mediaScore(a));
      const primary = ranked[0] || null;
      const primaryPlaying = !!(primary && !primary.paused && !primary.ended);
      if (ytPlay) {
        ytPlay.click();
      } else if (primaryPlaying) {
        // Pause the primary player, plus any other audible playback
        // (muted previews elsewhere keep their own business).
        elements.forEach((el) => {
          if (!el.paused && !el.ended && (el === primary || (!el.muted && el.volume > 0))) {
            try { el.pause(); } catch (e) { /* stay silent */ }
          }
        });
      } else {
        let done = false;
        if (siteButtonFirstHost) done = clickPlayButton(primary);
        if (!done) {
          for (const el of ranked) {
            if (!el.paused && !el.ended) continue;
            try {
              await el.play();
              done = true;
              break;
            } catch (e) { /* autoplay policy or dead element: try the next */ }
          }
        }
        if (!done) done = clickPlayButton(primary);
        if (!done && primary) {
          // Last resort: several players toggle on a surface click.
          try { primary.click(); } catch (e) { /* stay silent */ }
        }
      }
    } else if (action === "next") {
      const button = document.querySelector(".ytp-next-button")
        || (spotifyHost ? document.querySelector('button[aria-label="Next"]') : null);
      if (button) button.click();
    } else if (action === "previous") {
      const button = spotifyHost
        ? document.querySelector('button[aria-label="Previous"]') : null;
      if (button) button.click();
    } else if (action === "toggleCamera") {
      const button = cameraButton();
      if (button) button.click();
    }
    report(true);
  };

  try {
    chrome.runtime.onMessage.addListener((message) => {
      if (!message) return;
      if (message.type === "tab-command") executeCommand(message.action);
      // Background poll (30 s): message delivery isn't timer-throttled
      // like this tab's 1 Hz loop in hidden tabs, so this keeps the
      // tab's entry fresh while backgrounded.
      else if (message.type === "tab-poll") report(true);
    });
  } catch (e) { /* no runtime: stay silent */ }

  const gone = () => {
    try {
      chrome.runtime.sendMessage(
        { type: "tab-state", sessionId, present: false },
        () => { void chrome.runtime.lastError; });
    } catch (e) { /* ignore */ }
  };

  document.addEventListener("play", () => {
    everPlayed = true;
    mediaCache.at = 0;
    report(true);
  }, true);
  // YouTube SPA navigation: report (or definitively exit) right away
  // instead of waiting for the next 1 Hz poll.
  document.addEventListener("yt-navigate-finish", () => {
    mediaCache.at = 0;
    report(true);
  });
  document.addEventListener("pause", () => report(true), true);
  window.addEventListener("pagehide", gone);
  setInterval(() => report(false), 1000);
  report(true);
})();
