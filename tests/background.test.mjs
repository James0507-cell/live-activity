import { test } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"

// Minimal chrome.* stub so the service-worker script loads under Node.
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener() {} },
    onInstalled: { addListener() {} },
    onStartup: { addListener() {} },
    connectNative() {
      return {
        onMessage: { addListener() {} },
        onDisconnect: { addListener() {} },
        postMessage() {}
      }
    },
    sendNativeMessage(_host, _payload, callback) { callback({ ok: true }) }
  },
  tabs: {
    query(_q, callback) { callback([]) },
    onRemoved: { addListener() {} },
    sendMessage() {}
  },
  scripting: { executeScript() {} },
  alarms: { create() {}, onAlarm: { addListener() {} } },
  webNavigation: { getAllFrames(_details, callback) { callback([]) } },
  storage: {
    local: {
      get(_keys, callback) { callback({}) },
      set(_obj, callback) { if (callback) callback() }
    }
  }
}

const require = createRequire(import.meta.url)
const B = require("../browser-extension/background.js")

const report = (over) => Object.assign({
  type: "tab-state", sessionId: "top-sess", present: true,
  title: "Article", hostname: "news.example.com", playing: false,
  canPlay: false, canNext: false, canPrev: false, canCamera: false
}, over || {})

test("mergeFrameReports keeps the top frame identity, ORs state from embeds", () => {
  const now = 100000
  const top = { frameId: 0, at: now, payload: report() }
  const embed = {
    frameId: 3, at: now - 100,
    payload: report({
      sessionId: "embed-sess", hostname: "www.youtube.com",
      title: "Embedded Video", artist: "Channel",
      playing: true, canPlay: true, canNext: true,
      artworkUrl: "https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg"
    })
  }
  const merged = B.mergeFrameReports([top, embed], "top-sess", now)
  assert.equal(merged.viewed, false)
  embed.payload.viewed = true
  assert.equal(B.mergeFrameReports([top, embed], "top-sess", now).viewed, true)
  assert.equal(merged.sessionId, "top-sess")
  assert.equal(merged.title, "Article")
  assert.equal(merged.hostname, "news.example.com")
  assert.equal(merged.playing, true)
  assert.equal(merged.canPlay, true)
  assert.equal(merged.canNext, true)
  assert.equal(merged.canCamera, false)
})

test("mergeFrameReports adopts an embed when the top frame never reported", () => {
  const now = 200000
  const embed = {
    frameId: 2, at: now,
    payload: report({ sessionId: "embed-sess", hostname: "player.vimeo.com", playing: true, canPlay: true })
  }
  const merged = B.mergeFrameReports([embed], "embed-sess", now)
  assert.equal(merged.hostname, "player.vimeo.com")
  assert.equal(merged.playing, true)
})

test("mergeFrameReports expires stale frames and handles empty input", () => {
  const now = 300000
  const stale = { frameId: 0, at: now - 200000, payload: report({ playing: true }) }
  assert.equal(B.mergeFrameReports([stale], "s", now), null)
  assert.equal(B.mergeFrameReports([], "s", now), null)
  const fresh = { frameId: 0, at: now, payload: report() }
  const merged = B.mergeFrameReports([stale, fresh], "s", now)
  assert.equal(merged.playing, false)
})

test("eligibleSubReport admits real players and rejects ad-like frames", () => {
  assert.equal(B.eligibleSubReport(report({ playing: true })), true)
  assert.equal(B.eligibleSubReport(report({ viewed: true })), true)
  assert.equal(B.eligibleSubReport(report({ artworkUrl: "https://i.ytimg.com/vi/x/hqdefault.jpg" })), true)
  assert.equal(B.eligibleSubReport(report({ artist: "Someone" })), true)
  assert.equal(B.eligibleSubReport(report({ playing: false, canPlay: true })), false)
  assert.equal(B.eligibleSubReport(report()), false)
})
