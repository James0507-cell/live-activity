#!/usr/bin/env python3
"""Native-messaging bridge for the Live Activity browser companion.

Chrome/Chromium invoke this once per message from the extension's
content script (chrome.runtime.sendNativeMessage). Protocol: stdin gets
one 4-byte little-endian length-prefixed JSON message; stdout must get
exactly one such reply. The bridge validates one tab-state report,
merges it into tabs.json under the user state dir (atomic rewrite,
0600), and lets the shell's FileView pick it up.

Only metadata crosses: tab session id, title, artist, hostname, media
session artwork/favicon URLs, and playback state. No page content.
Stdout is the protocol channel — diagnostics go to stderr only.
"""

import contextlib
import fcntl
import json
import os
import re
import select
import struct
import sys
import time
import uuid

MAX_MESSAGE = 1024 * 1024
MAX_TABS = 32
# Generous: Chrome throttles timers in long-hidden tabs to ~1/min, and
# the extension's background poll (30 s) refreshes them by message
# instead. Closing a tab removes its entry immediately (present:false
# via onRemoved); this window only bounds discarded/abandoned tabs.
STALE_MS = 90000
HOSTNAME_RE = re.compile(r"^[a-z0-9.-]{1,253}$", re.IGNORECASE)
VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
# A YouTube thumbnail has a fixed unsigned URL per video id, so a signed
# MediaSession artwork URL is normalized back to it: the signed form
# expires, the unsigned form does not.
YOUTUBE_PATTERNS = [
    re.compile(r"i\.ytimg\.com/vi/([A-Za-z0-9_-]{11})/"),
    re.compile(r"youtube\.com/watch\?(?:[^#&]*&)*v=([A-Za-z0-9_-]{11})(?:[&#]|$)"),
    re.compile(r"youtube\.com/(?:shorts|live|embed|v)/([A-Za-z0-9_-]{11})(?:[/?&#]|$)"),
    re.compile(r"youtu\.be/([A-Za-z0-9_-]{11})(?:[/?&#]|$)"),
]


def youtube_video_id(*values):
    for value in values:
        text = clean(value, 500)
        if VIDEO_ID_RE.match(text):
            return text
        for pattern in YOUTUBE_PATTERNS:
            matched = pattern.search(text)
            if matched:
                return matched.group(1)
    return ""


def youtube_thumbnail(video_id):
    if VIDEO_ID_RE.match(video_id or ""):
        return f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    return ""


def clean(value, limit):
    text = str(value or "")
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()[:limit]


def clean_url(value):
    url = clean(value, 500)
    if re.match(r"^(https?|file)://", url, re.IGNORECASE):
        return url
    return ""


def state_path():
    base = os.environ.get("XDG_STATE_HOME") or os.path.join(
        os.environ.get("HOME", ""), ".local", "state")
    return os.path.join(base, "james0507.activity", "tabs.json")


def load_tabs(path):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        tabs = data.get("tabs") if isinstance(data, dict) else None
        return tabs if isinstance(tabs, list) else []
    except (OSError, ValueError):
        return []


def save_tabs(path, tabs):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump({"tabs": tabs}, handle, separators=(",", ":"))
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


# --- tab transport commands -------------------------------------------------
# Native messaging is extension -> host only, so commands travel back in
# the reply to a tab's next report: the shell queues a command here
# (`--command` mode), the bridge drains the session's queue into the
# reply, and the extension's background worker forwards each command to
# the tab's content script, which plays/pauses that tab's own media
# element. Delivery latency is bounded by the content script's report
# heartbeat (see content.js).

MAX_COMMANDS = 64
COMMAND_TTL_MS = 120_000
VALID_ACTIONS = ("playPause", "next", "previous", "toggleCamera")


def commands_path():
    base = os.environ.get("XDG_STATE_HOME") or os.path.join(
        os.environ.get("HOME", ""), ".local", "state")
    return os.path.join(base, "james0507.activity", "tab-commands.json")


@contextlib.contextmanager
def _commands_lock(path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    handle = open(path + ".lock", "a+", encoding="utf-8")
    try:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()


def _load_commands(path):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        commands = data.get("commands") if isinstance(data, dict) else None
        return commands if isinstance(commands, list) else []
    except (OSError, ValueError):
        return []


def _save_commands(path, commands):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump({"commands": commands}, handle, separators=(",", ":"))
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _live_commands(commands, now_ms):
    return [c for c in commands
            if isinstance(c, dict) and c.get("sessionId") and c.get("action") in VALID_ACTIONS
            and now_ms - int(c.get("queuedAt") or 0) <= COMMAND_TTL_MS]


def queue_command(session_id, action):
    session_id = clean(session_id, 80)
    if not session_id or action not in VALID_ACTIONS:
        return ""
    path = commands_path()
    now_ms = int(time.time() * 1000)
    command = {
        "id": uuid.uuid4().hex,
        "sessionId": session_id,
        "action": action,
        "queuedAt": now_ms,
    }
    with _commands_lock(path):
        commands = _live_commands(_load_commands(path), now_ms)
        commands.append(command)
        _save_commands(path, commands[-MAX_COMMANDS:])
    return command["id"]


def drain_commands(session_id):
    session_id = clean(session_id, 80)
    if not session_id:
        return []
    path = commands_path()
    now_ms = int(time.time() * 1000)
    with _commands_lock(path):
        commands = _load_commands(path)
        mine = [c for c in _live_commands(commands, now_ms)
                if c["sessionId"] == session_id]
        if mine:
            _save_commands(path, [c for c in _live_commands(commands, now_ms)
                                  if c["sessionId"] != session_id])
    return [{"id": c["id"], "action": c["action"]} for c in mine]


def drop_commands(session_id):
    session_id = clean(session_id, 80)
    if not session_id:
        return
    path = commands_path()
    now_ms = int(time.time() * 1000)
    with _commands_lock(path):
        commands = _load_commands(path)
        kept = [c for c in _live_commands(commands, now_ms)
                if c["sessionId"] != session_id]
        if len(kept) != len(commands):
            _save_commands(path, kept)


def merge(message):
    if not isinstance(message, dict) or message.get("type") != "tab-state":
        return False
    session_id = clean(message.get("sessionId"), 80)
    if not session_id:
        return False
    path = state_path()
    now_ms = int(time.time() * 1000)
    tabs = [t for t in load_tabs(path)
            if isinstance(t, dict) and t.get("sessionId")
            and now_ms - int(t.get("updatedAt") or 0) <= STALE_MS]

    if message.get("present") is False:
        tabs = [t for t in tabs if t["sessionId"] != session_id]
    else:
        hostname = clean(message.get("hostname"), 253).lower()
        video_id = youtube_video_id(
            message.get("videoId"), message.get("artworkUrl"), message.get("url"))
        thumbnail = youtube_thumbnail(video_id)
        entry = {
            "sessionId": session_id,
            "title": clean(message.get("title"), 200),
            "artist": clean(message.get("artist"), 120),
            "hostname": hostname if HOSTNAME_RE.match(hostname) else "",
            "faviconUrl": clean_url(message.get("faviconUrl")),
            "artworkUrl": thumbnail or clean_url(message.get("artworkUrl")),
            "videoId": video_id,
            "thumbnailUrl": thumbnail,
            "playing": message.get("playing") is True,
            # What the extension can do to this tab (older extensions
            # report none of these and their tabs stay display-only).
            "canPlay": message.get("canPlay") is True,
            "canNext": message.get("canNext") is True,
            "canPrev": message.get("canPrev") is True,
            "canCamera": message.get("canCamera") is True,
            "cameraOn": message.get("cameraOn") if isinstance(message.get("cameraOn"), bool) else None,
            "dbgCam": clean(message.get("dbgCam"), 160),
            "viewed": message.get("viewed") is True,
            "browser": clean(message.get("browser"), 32).lower()
                       if clean(message.get("browser"), 32).lower() in
                       ("google-chrome", "chromium", "brave", "edge", "vivaldi", "opera")
                       else "",
            # Detection diagnostics (media-search counters), kept so
            # "why isn't this tab detected" is answerable from
            # tabs.json. Numbers only, clamped.
            "dbg": {
                key: max(0, min(1000000, int((message.get("dbg") or {}).get(key) or 0)))
                if isinstance((message.get("dbg") or {}).get(key), (int, float))
                else 0
                for key in ("nodes", "light", "deep")
            },
            "updatedAt": now_ms,
        }
        if not entry["title"] and not entry["playing"]:
            return False
        tabs = [t for t in tabs if t["sessionId"] != session_id]
        tabs.append(entry)

    tabs.sort(key=lambda t: (not t.get("playing"), t.get("title") or ""))
    save_tabs(path, tabs[:MAX_TABS])
    return True


def read_message(stream):
    header = stream.read(4)
    if len(header) < 4:
        return None
    (length,) = struct.unpack("<I", header)
    if length <= 0 or length > MAX_MESSAGE:
        return None
    body = stream.read(length)
    if len(body) < length:
        return None
    return json.loads(body.decode("utf-8"))


def write_message(stream, payload):
    body = json.dumps(payload).encode("utf-8")
    stream.write(struct.pack("<I", len(body)))
    stream.write(body)
    stream.flush()


def _handle_report(message, sessions):
    """Merge one tab report; reply with any queued commands for it."""
    if not isinstance(message, dict) or message.get("type") != "tab-state":
        return {"ok": False, "sessionId": "", "commands": []}
    session_id = clean(message.get("sessionId"), 80)
    # Serialize concurrent reports from several tabs so their
    # read-modify-write of tabs.json cannot lose entries.
    with _commands_lock(state_path()):
        ok = merge(message)
    commands = []
    if ok and message.get("present") is False:
        sessions.discard(session_id)
        drop_commands(session_id)
    elif ok and session_id:
        sessions.add(session_id)
        commands = drain_commands(session_id)
    return {"ok": ok, "sessionId": session_id, "commands": commands}


def serve():
    """Serve one native-messaging connection until stdin closes.

    Used both for one-shot sendNativeMessage calls (Chrome closes
    stdin after the reply) and for the extension's persistent
    connectNative port: between reports, queued commands for sessions
    seen on this connection are pushed unsolicited every ~100 ms, so a
    click in the shell reaches its tab almost immediately instead of
    waiting for the tab's next heartbeat report.
    """
    fd_in = sys.stdin.buffer.fileno()
    out = sys.stdout.buffer
    sessions = set()
    buffer = b""
    while True:
        try:
            ready, _, _ = select.select([fd_in], [], [], 0.05)
        except (OSError, ValueError):
            return 0
        if ready:
            try:
                chunk = os.read(fd_in, 65536)
            except OSError:
                return 0
            if not chunk:
                return 0
            buffer += chunk
            while len(buffer) >= 4:
                (length,) = struct.unpack("<I", buffer[:4])
                if length <= 0 or length > MAX_MESSAGE:
                    buffer = b""
                    break
                if len(buffer) < 4 + length:
                    break
                payload = buffer[4:4 + length]
                buffer = buffer[4 + length:]
                try:
                    message = json.loads(payload.decode("utf-8"))
                except (ValueError, UnicodeDecodeError):
                    message = None
                try:
                    reply = _handle_report(message, sessions)
                except Exception as error:  # never break the protocol channel
                    print(f"james0507.activity bridge: {error}", file=sys.stderr)
                    reply = {"ok": False, "sessionId": "", "commands": []}
                try:
                    write_message(out, reply)
                except OSError:
                    return 0
        for session_id in list(sessions):
            try:
                commands = drain_commands(session_id)
            except Exception as error:
                print(f"james0507.activity bridge: {error}", file=sys.stderr)
                continue
            if commands:
                try:
                    write_message(out, {"type": "commands",
                                        "sessionId": session_id,
                                        "commands": commands})
                except OSError:
                    return 0


def main(argv):
    # Shell-invoked mode (not part of the native-messaging protocol):
    # queue one transport command for a tab session.
    if len(argv) > 1 and argv[1] == "--command":
        if len(argv) != 4:
            print("usage: browser_bridge.py --command <sessionId> <action>",
                  file=sys.stderr)
            return 2
        command_id = queue_command(argv[2], argv[3])
        print(json.dumps({"ok": bool(command_id), "id": command_id}))
        return 0 if command_id else 1

    return serve()


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
