// Relay between content scripts and the native-messaging bridge.
// Content scripts cannot call chrome.runtime.sendNativeMessage, so they
// sendMessage here and this worker forwards to the host, filling in the
// tab's favicon from the sender tab when the page didn't declare one.
const HOST = "james0507.activity";
const sessionByTab = new Map();

// Which Chromium-family browser this extension runs in, derived from
// the UA brands (Chromium's UA also contains "Chrome/", so brands are
// the reliable signal). The shell uses it to replace only THIS
// browser's aggregated MPRIS source with its tabs — other browsers'
// sources (e.g. a Chromium Spotify app window with no companion)
// must survive.
const BROWSER_KIND = (() => {
  try {
    const brands = (navigator.userAgentData && navigator.userAgentData.brands) || [];
    const names = brands.map((b) => String(b.brand || "").toLowerCase());
    if (names.some((n) => n.includes("brave"))) return "brave";
    if (names.some((n) => n.includes("microsoft edge"))) return "edge";
    if (names.some((n) => n.includes("vivaldi"))) return "vivaldi";
    if (names.some((n) => n.includes("opera"))) return "opera";
    if (names.some((n) => n.includes("google chrome"))) return "google-chrome";
    if (names.some((n) => n.includes("chromium"))) return "chromium";
  } catch (e) { /* fall through to UA sniffing */ }
  const ua = navigator.userAgent || "";
  if (ua.includes("Edg/")) return "edge";
  if (ua.includes("OPR/")) return "opera";
  return "chromium";
})();

// Fallback video-id extraction from the sender tab's URL, for pages
// whose content script reported before YouTube set its MediaSession
// artwork (the bridge also derives the id from the artwork path).
function videoIdFromUrl(value) {
  try {
    const url = new URL(value);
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
}

function forward(payload) {
  return new Promise((resolve) => {
    // Preferred: the persistent port (below), which also delivers
    // transport commands the moment they are queued. Fallback while
    // the port is (re)connecting: one-shot sendNativeMessage, whose
    // reply carries any queued commands for this report.
    if (ensureNativePort()) {
      try {
        nativePort.postMessage(payload);
        resolve({ ok: true });
        return;
      } catch (e) { /* fallen through to the one-shot path */ }
    }
    try {
      chrome.runtime.sendNativeMessage(HOST, payload, (response) => {
        void chrome.runtime.lastError;
        resolve(response || {});
      });
    } catch (e) {
      resolve({});
    }
  });
}

function routeCommandsToTab(tabId, commands) {
  if (tabId === null || tabId === undefined || !commands || commands.length === 0) return;
  // Deliver per frame: embedded players (a YouTube/Vimeo iframe in a
  // news page, a Reddit embed) live in subframes, and tabs.sendMessage
  // with a frameId reaches exactly that frame's content script. The
  // frames we know about are the ones that have reported.
  const frames = frameReports.get(tabId);
  const frameIds = frames && frames.size > 0 ? Array.from(frames.keys()) : [0];
  for (const command of commands) {
    for (const frameId of frameIds) {
      try {
        chrome.tabs.sendMessage(tabId,
          { type: "tab-command", id: command.id, action: command.action },
          { frameId },
          () => { void chrome.runtime.lastError; });
      } catch (e) { /* tab gone: stay silent */ }
    }
  }
}

function routeCommandsForSession(sessionId, commands) {
  if (!sessionId || !commands || commands.length === 0) return;
  for (const [tabId, session] of sessionByTab.entries()) {
    if (session === sessionId) {
      routeCommandsToTab(tabId, commands);
      return;
    }
  }
}

// Persistent native-messaging port: the bridge pushes queued
// transport commands over it as soon as they exist (polling its
// command queue every ~100 ms), instead of waiting for the tab's
// next heartbeat report — clicks land in ~a few hundred ms. The
// worker reconnects at top level on every wake; the bridge exits
// when Chrome closes the port (worker terminated).
let nativePort = null;

function ensureNativePort() {
  if (nativePort) return true;
  try {
    nativePort = chrome.runtime.connectNative(HOST);
    nativePort.onMessage.addListener((message) => {
      if (message && Array.isArray(message.commands)) {
        routeCommandsForSession(message.sessionId, message.commands);
      }
    });
    nativePort.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      nativePort = null;
    });
    return true;
  } catch (e) {
    nativePort = null;
    return false;
  }
}

ensureNativePort();

// Per-tab frame reports, aggregated into the single tab entry the
// bridge and sheet know about. Embedded players (YouTube/Vimeo/
// Twitch iframes on news, Reddit, blogs…) report from their subframe;
// the top frame gives the tab its title/hostname/session. A subframe
// only counts when it looks like a real player (playing, or carrying
// MediaSession artwork/artist) so ad iframes don't create phantom
// tabs. Pure helpers below are unit-tested under Node.
const frameReports = new Map();

function mergeFrameReports(reports, primarySessionId, now) {
  const fresh = (reports || []).filter((r) => r && r.payload && now - r.at <= 95000);
  if (fresh.length === 0) return null;
  const byRecency = fresh.slice().sort((a, b) => b.at - a.at);
  const top = byRecency.find((r) => r.frameId === 0);
  const merged = Object.assign({}, (top || byRecency[0]).payload);
  merged.sessionId = primarySessionId;
  merged.playing = fresh.some((r) => r.payload.playing === true);
  merged.canPlay = fresh.some((r) => r.payload.canPlay === true);
  merged.canNext = fresh.some((r) => r.payload.canNext === true);
  merged.canPrev = fresh.some((r) => r.payload.canPrev === true);
  merged.canCamera = fresh.some((r) => r.payload.canCamera === true);
  merged.viewed = fresh.some((r) => r.payload.viewed === true);
  return merged;
}

function eligibleSubReport(payload) {
  return payload.playing === true || !!payload.artworkUrl || !!payload.artist
    || payload.viewed === true;
}

// Last forwarded aggregate per tab, persisted so a discarded tab
// (renderer frozen by Chrome — no content script runs, but the tab
// and its paused video still exist) can be kept listed by the poll
// keepalive below, across worker restarts too. Closed tabs are
// removed via onRemoved, so this never ghosts a closed tab.
const lastAggregateByTab = new Map();

function aggregateSignature(p) {
  return [p.sessionId, p.title, p.hostname, p.playing, p.canPlay,
    p.canNext, p.canPrev, p.canCamera, p.viewed].join("|");
}

function persistAggregates() {
  try {
    const obj = {};
    for (const [tabId, rec] of lastAggregateByTab.entries()) {
      obj[String(tabId)] = { payload: rec.payload, sig: rec.sig };
    }
    chrome.storage.local.set({ liveActivityTabs: obj }, () => { void chrome.runtime.lastError; });
  } catch (e) { /* storage unavailable: keepalive is best-effort */ }
}

function rememberAggregate(tabId, payload) {
  if (tabId === null || tabId === undefined || !payload || payload.present === false) return;
  const sig = aggregateSignature(payload);
  const existing = lastAggregateByTab.get(tabId);
  if (existing && existing.sig === sig) { existing.at = Date.now(); return; }
  lastAggregateByTab.set(tabId, { at: Date.now(), sig, payload });
  persistAggregates();
}

function forgetAggregate(tabId) {
  if (lastAggregateByTab.delete(tabId)) persistAggregates();
}

// Restore gating: poll/onRemoved must wait for this, or a fresh
// worker sweeps with an empty map (the restore callback races the
// startup poll) and closed-tab cleanup never happens.
let aggregateRestore = Promise.resolve();
try {
  aggregateRestore = new Promise((resolve) => {
    chrome.storage.local.get(["liveActivityTabs"], (res) => {
      void chrome.runtime.lastError;
      const obj = res && res.liveActivityTabs;
      if (obj) {
        for (const [tabId, rec] of Object.entries(obj)) {
          if (rec && rec.payload) {
            lastAggregateByTab.set(Number(tabId), { at: 0, sig: rec.sig || "", payload: rec.payload });
            if (rec.payload.sessionId) sessionByTab.set(Number(tabId), rec.payload.sessionId);
          }
        }
      }
      resolve();
    });
  });
} catch (e) { /* storage unavailable: empty map is fine */ }

function rememberFrame(tabId, frameId, payload) {
  let frames = frameReports.get(tabId);
  if (!frames) { frames = new Map(); frameReports.set(tabId, frames); }
  frames.set(frameId, { at: Date.now(), payload });
}

function forgetFrame(tabId, frameId) {
  const frames = frameReports.get(tabId);
  if (!frames) return;
  frames.delete(frameId);
  if (frames.size === 0) frameReports.delete(tabId);
}

function aggregateForTab(tabId, primarySessionId) {
  const frames = frameReports.get(tabId);
  if (!frames || frames.size === 0) return null;
  const list = [];
  for (const [frameId, rec] of frames.entries()) {
    list.push({ frameId, at: rec.at, payload: rec.payload });
  }
  return mergeFrameReports(list, primarySessionId, Date.now());
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== "tab-state" || !message.sessionId) return false;
  const tabId = sender && sender.tab ? sender.tab.id : null;
  const frameId = sender && typeof sender.frameId === "number" ? sender.frameId : 0;
  const payload = Object.assign({}, message);
  if (!payload.faviconUrl && sender && sender.tab && sender.tab.favIconUrl) {
    payload.faviconUrl = sender.tab.favIconUrl;
  }
  if (!payload.videoId && sender && sender.tab && sender.tab.url) {
    payload.videoId = videoIdFromUrl(sender.tab.url);
  }
  if (!payload.browser) payload.browser = BROWSER_KIND;
  const finish = (promise) => promise.then((response) => {
    sendResponse({ ok: Boolean(response && response.ok) });
    // Fallback-path replies carry queued commands for this report;
    // the persistent port delivers them separately (above).
    const commands = response && Array.isArray(response.commands) ? response.commands : [];
    routeCommandsToTab(tabId, commands);
  });

  if (payload.present === false) {
    forgetFrame(tabId, frameId);
    if (frameId === 0) {
      sessionByTab.delete(tabId);
      frameReports.delete(tabId);
      forgetAggregate(tabId);
      finish(forward(payload));
    } else {
      const primary = sessionByTab.get(tabId);
      const aggregate = primary ? aggregateForTab(tabId, primary) : null;
      if (aggregate) rememberAggregate(tabId, aggregate);
      finish(forward(aggregate
        || { type: "tab-state", sessionId: primary || payload.sessionId, present: false }));
    }
    return true;
  }

  if (frameId === 0) {
    if (tabId !== null && tabId !== undefined) sessionByTab.set(tabId, payload.sessionId);
    rememberFrame(tabId, frameId, payload);
    const toSend = aggregateForTab(tabId, payload.sessionId) || payload;
    rememberAggregate(tabId, toSend);
    finish(forward(toSend));
    return true;
  }

  // Subframe (embedded player): only real-looking players aggregate.
  if (!eligibleSubReport(payload)) {
    sendResponse({ ok: true });
    return true;
  }
  rememberFrame(tabId, frameId, payload);
  let primary = sessionByTab.get(tabId);
  if (!primary) {
    primary = payload.sessionId;
    if (tabId !== null && tabId !== undefined) sessionByTab.set(tabId, primary);
  }
  const aggregate = aggregateForTab(tabId, primary);
  if (aggregate) {
    rememberAggregate(tabId, aggregate);
    finish(forward(aggregate));
  } else sendResponse({ ok: true });
  return true;
});

// Reloading or updating the extension orphans the content scripts in
// already-open tabs: they keep running but their chrome.* calls fail,
// so those tabs silently stop reporting until the page reloads. The
// fix that needs no page refresh (and never disturbs a tab in use,
// e.g. a meeting): on install/update/startup, inject the content
// script into every open tab that can host it. Its versioned guard
// makes re-injection into a healthy tab a no-op.
function injectAllTabs() {
  try {
    chrome.tabs.query({}, (tabs) => {
      void chrome.runtime.lastError;
      for (const tab of tabs || []) {
        if (!tab.id || !tab.url || !/^(https?|file):\/\//.test(tab.url)) continue;
        try {
          chrome.scripting.executeScript(
            { target: { tabId: tab.id }, files: ["content.js"], allFrames: true },
            () => { void chrome.runtime.lastError; });
        } catch (e) { /* tab gone mid-loop: stay silent */ }
      }
    });
  } catch (e) { /* tabs API unavailable: stay silent */ }
}

chrome.runtime.onInstalled.addListener(() => injectAllTabs());
chrome.runtime.onStartup.addListener(() => injectAllTabs());

// Keep hidden tabs fresh: Chrome throttles timers in long-backgrounded
// tabs to ~1/min, which starves their 1 Hz report loop and used to
// make live tabs (e.g. a Teams meeting in another window) vanish from
// the badge, then reappear when un-throttled. A 30 s alarm polls every
// frame by message instead — message delivery is not timer-throttled,
// so the content script reports on demand. This also rebuilds state
// after this worker restarts (its in-memory frame map is gone):
// polling asks every frame to report again.
function pollAllTabsInner() {
  try {
    chrome.tabs.query({}, (tabs) => {
      void chrome.runtime.lastError;
      // Sweep aggregates for tabs that no longer exist (closed while
      // this worker was asleep and onRemoved never ran here): tell
      // the bridge they are gone instead of letting them expire.
      const liveTabIds = new Set((tabs || []).map((t) => t.id));
      for (const [tabId, rec] of Array.from(lastAggregateByTab.entries())) {
        if (!liveTabIds.has(tabId)) {
          if (rec.payload && rec.payload.sessionId) {
            forward({ type: "tab-state", sessionId: rec.payload.sessionId, present: false });
          }
          forgetAggregate(tabId);
        }
      }
      for (const tab of tabs || []) {
        if (!tab.id || !tab.url || !/^(https?|file):\/\//.test(tab.url)) continue;
        if (tab.discarded) {
          // Renderer frozen by Chrome: no script can report, but the
          // tab (and its opened, paused video) still exists. Re-send
          // its last known state so it stays listed truthfully until
          // the tab is closed (onRemoved) or activated (real reports
          // resume and overwrite it).
          const stored = lastAggregateByTab.get(tab.id);
          if (stored) forward(stored.payload);
          continue;
        }
        try {
          chrome.webNavigation.getAllFrames({ tabId: tab.id }, (frames) => {
            void chrome.runtime.lastError;
            for (const frame of frames || []) {
              try {
                chrome.tabs.sendMessage(tab.id, { type: "tab-poll" },
                  { frameId: frame.frameId },
                  () => { void chrome.runtime.lastError; });
              } catch (e) { /* frame gone mid-loop: stay silent */ }
            }
          });
        } catch (e) { /* webNavigation unavailable: poll the top frame */
          try {
            chrome.tabs.sendMessage(tab.id, { type: "tab-poll" }, { frameId: 0 },
              () => { void chrome.runtime.lastError; });
          } catch (ignored) { /* stay silent */ }
        }
      }
    });
  } catch (e) { /* tabs API unavailable: stay silent */ }
}

function pollAllTabs() {
  aggregateRestore.then(() => pollAllTabsInner());
}

try {
  chrome.alarms.create("live-activity-poll", { periodInMinutes: 0.5 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm && alarm.name === "live-activity-poll") pollAllTabs();
  });
} catch (e) { /* alarms unavailable: heartbeat reports still work */ }

// Sweep + poll once at startup too, so a fresh worker (e.g. just
// reloaded) clears aggregates for tabs closed while it was asleep.
pollAllTabs();

chrome.tabs.onRemoved.addListener((tabId) => {
  // Wait for the storage restore first: this worker may be a fresh
  // instance (idle-killed since the tab last reported), with empty
  // in-memory maps — the persisted aggregate has the session id.
  aggregateRestore.then(() => {
    const stored = lastAggregateByTab.get(tabId);
    const sessionId = sessionByTab.get(tabId) || (stored && stored.payload.sessionId);
    sessionByTab.delete(tabId);
    frameReports.delete(tabId);
    forgetAggregate(tabId);
    if (sessionId) {
      forward({ type: "tab-state", sessionId, present: false });
    }
  });
});

// Exported for the Node unit tests only; absent in the service worker.
if (typeof module !== "undefined" && module.exports) {
  module.exports = { mergeFrameReports, eligibleSubReport };
}
