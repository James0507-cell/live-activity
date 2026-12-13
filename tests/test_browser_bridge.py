#!/usr/bin/env python3
"""Bridge merge tests: run with `python3 tests/test_browser_bridge.py`."""

import importlib.util
import json
import os
import sys
import tempfile
import unittest

PLUGIN_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location(
    "browser_bridge", os.path.join(PLUGIN_DIR, "browser_bridge.py"))
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


class BridgeTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_state = os.environ.get("XDG_STATE_HOME")
        os.environ["XDG_STATE_HOME"] = self.tmp.name

    def tearDown(self):
        if self.old_state is None:
            os.environ.pop("XDG_STATE_HOME", None)
        else:
            os.environ["XDG_STATE_HOME"] = self.old_state
        self.tmp.cleanup()

    def tabs(self):
        path = bridge.state_path()
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)["tabs"]

    def report(self, **over):
        message = {
            "type": "tab-state",
            "sessionId": "sess1",
            "present": True,
            "title": "A Video",
            "artist": "A Channel",
            "hostname": "www.youtube.com",
            "faviconUrl": "https://www.youtube.com/favicon.ico",
            "artworkUrl": "",
            "playing": True,
        }
        message.update(over)
        self.assertTrue(bridge.merge(message))
        return self.tabs()[0]

    def test_signed_artwork_becomes_unsigned_thumbnail(self):
        entry = self.report(
            artworkUrl="https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg"
                       "?sqp=-oaymwEnCNAC&rs=AOn4CLC")
        self.assertEqual(entry["videoId"], "ply7V4MUGlk")
        self.assertEqual(entry["thumbnailUrl"],
                         "https://i.ytimg.com/vi/ply7V4MUGlk/hqdefault.jpg")
        self.assertEqual(entry["artworkUrl"], entry["thumbnailUrl"])

    def test_reported_video_id_wins_without_artwork(self):
        entry = self.report(videoId="_YavgYvMMOY")
        self.assertEqual(entry["thumbnailUrl"],
                         "https://i.ytimg.com/vi/_YavgYvMMOY/hqdefault.jpg")

    def test_video_id_from_page_url_fallback(self):
        entry = self.report(url="https://www.youtube.com/shorts/dQw4w9WgXcQ")
        self.assertEqual(entry["videoId"], "dQw4w9WgXcQ")

    def test_invalid_video_id_is_dropped(self):
        entry = self.report(videoId="not a real id!!",
                            artworkUrl="https://example.com/cover.jpg")
        self.assertEqual(entry["videoId"], "")
        self.assertEqual(entry["thumbnailUrl"], "")
        self.assertEqual(entry["artworkUrl"], "https://example.com/cover.jpg")

    def test_capabilities_pass_through_only_when_reported(self):
        entry = self.report(canPlay=True, canNext=True, canCamera=True, viewed=True,
                            cameraOn=False, browser="Google-Chrome",
                            dbg={"nodes": 12345, "light": 2, "deep": "bogus"})
        self.assertTrue(entry["canPlay"])
        self.assertTrue(entry["canNext"])
        self.assertTrue(entry["canCamera"])
        self.assertTrue(entry["viewed"])
        self.assertEqual(entry["cameraOn"], False)
        self.assertEqual(entry["browser"], "google-chrome")
        self.assertFalse(entry["canPrev"])
        self.assertEqual(entry["dbg"], {"nodes": 12345, "light": 2, "deep": 0})
        self.report(sessionId="sess2", title="Other")
        older = [t for t in self.tabs() if t["sessionId"] == "sess2"][0]
        self.assertFalse(older["canPlay"])

    def test_command_queue_drains_once_per_session(self):
        self.report()
        first = bridge.queue_command("sess1", "playPause")
        second = bridge.queue_command("sess1", "next")
        third = bridge.queue_command("sess1", "toggleCamera")
        bridge.queue_command("someone-else", "pause")
        bridge.queue_command("sess1", "bogus")
        drained = bridge.drain_commands("sess1")
        self.assertEqual([c["id"] for c in drained], [first, second, third])
        self.assertEqual([c["action"] for c in drained], ["playPause", "next", "toggleCamera"])
        self.assertEqual(bridge.drain_commands("sess1"), [])
        self.assertEqual(bridge.queue_command("", "playPause"), "")

    def test_native_reply_carries_queued_commands(self):
        import struct
        import subprocess

        bridge.queue_command("sess1", "playPause")
        message = {
            "type": "tab-state", "sessionId": "sess1", "present": True,
            "title": "A Video", "hostname": "www.youtube.com",
            "playing": True,
        }
        body = json.dumps(message).encode()
        framed = struct.pack("<I", len(body)) + body
        proc = subprocess.run(
            [sys.executable, os.path.join(PLUGIN_DIR, "browser_bridge.py")],
            input=framed, capture_output=True, timeout=10)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        (length,) = struct.unpack("<I", proc.stdout[:4])
        reply = json.loads(proc.stdout[4:4 + length])
        self.assertEqual(reply["ok"], True)
        self.assertEqual([c["action"] for c in reply["commands"]], ["playPause"])
        # Second poll: nothing left to deliver.
        proc2 = subprocess.run(
            [sys.executable, os.path.join(PLUGIN_DIR, "browser_bridge.py")],
            input=framed, capture_output=True, timeout=10)
        (length2,) = struct.unpack("<I", proc2.stdout[:4])
        reply2 = json.loads(proc2.stdout[4:4 + length2])
        self.assertEqual(reply2["commands"], [])

    def test_persistent_port_pushes_queued_commands(self):
        import select
        import struct
        import subprocess
        import time as time_mod

        proc = subprocess.Popen(
            [sys.executable, os.path.join(PLUGIN_DIR, "browser_bridge.py")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE)
        out_fd = proc.stdout.fileno()
        buffer = b""

        def read_frame(timeout=5):
            nonlocal buffer
            deadline = time_mod.time() + timeout
            while True:
                if len(buffer) >= 4:
                    (length,) = struct.unpack("<I", buffer[:4])
                    if len(buffer) >= 4 + length:
                        payload = buffer[4:4 + length]
                        buffer = buffer[4 + length:]
                        return json.loads(payload)
                remaining = deadline - time_mod.time()
                if remaining <= 0:
                    self.fail("timed out waiting for a frame from the bridge")
                ready, _, _ = select.select([out_fd], [], [], remaining)
                if not ready:
                    self.fail("timed out waiting for a frame from the bridge")
                chunk = os.read(out_fd, 65536)
                if not chunk:
                    self.fail("bridge closed stdout unexpectedly")
                buffer += chunk

        def write_frame(message):
            body = json.dumps(message).encode()
            proc.stdin.write(struct.pack("<I", len(body)) + body)
            proc.stdin.flush()

        try:
            write_frame({
                "type": "tab-state", "sessionId": "sess1", "present": True,
                "title": "A Video", "hostname": "www.youtube.com",
                "playing": True,
            })
            reply = read_frame()
            self.assertTrue(reply["ok"])
            self.assertEqual(reply["commands"], [])
            # No further report from the tab: the queued command must
            # be pushed unsolicited over the persistent port.
            bridge.queue_command("sess1", "next")
            pushed = read_frame(timeout=3)
            self.assertEqual(pushed["type"], "commands")
            self.assertEqual(pushed["sessionId"], "sess1")
            self.assertEqual([c["action"] for c in pushed["commands"]], ["next"])
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass
            proc.wait(timeout=5)

    def test_removal_still_works(self):
        self.report()
        self.assertTrue(bridge.merge({
            "type": "tab-state", "sessionId": "sess1", "present": False}))
        self.assertEqual(self.tabs(), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
