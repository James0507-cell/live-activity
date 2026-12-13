#!/bin/bash
# Installs the browser companion's native-messaging host manifest for
# every installed Chromium-based browser (Chrome, Chromium, Brave,
# Edge, Vivaldi, Opera), so the extension in ../browser-extension can
# report tab media to browser_bridge.py. The extension itself still
# needs one manual step per browser (Load unpacked) — Chromium
# browsers do not allow silently installing unpacked extensions.
# (Firefox is not supported: different native-host registration.
# Flatpak browsers are skipped — their sandboxes can't reach the host
# bridge.)
set -euo pipefail

plugin_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bridge="$plugin_dir/browser_bridge.py"
ext_manifest="$plugin_dir/browser-extension/manifest.json"

fail() { echo "install-browser-companion: $*" >&2; exit 1; }

[[ -f "$bridge" ]] || fail "bridge not found: $bridge"
[[ -f "$ext_manifest" ]] || fail "extension manifest not found: $ext_manifest"
chmod +x "$bridge"

ext_id="$(python3 - "$ext_manifest" <<'PY'
import base64, hashlib, json, sys
key = json.load(open(sys.argv[1]))["key"]
der = base64.b64decode(key)
digest = hashlib.sha256(der).digest()[:16]
print("".join(chr(ord("a") + (b >> 4)) + chr(ord("a") + (b & 15)) for b in digest))
PY
)"

config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
targets=()
for browser in google-chrome chromium BraveSoftware/Brave-Browser microsoft-edge vivaldi opera; do
  dir="$config_home/$browser/NativeMessagingHosts"
  if [[ -d "$config_home/$browser" ]]; then
    targets+=("$dir")
  fi
done
[[ ${#targets[@]} -gt 0 ]] || fail "no supported browser config dir under $config_home"

action="${1:-install}"

for dir in "${targets[@]}"; do
  manifest="$dir/james0507.activity.json"
  if [[ -L "$dir" || -L "$manifest" ]]; then
    fail "refusing symlinked path: $dir"
  fi
  if [[ "$action" == "--uninstall" ]]; then
    rm -f "$manifest"
    echo "removed $manifest"
    continue
  fi
  mkdir -p "$dir"
  python3 - "$manifest" "$bridge" "$ext_id" <<'PY'
import json, os, sys, tempfile
manifest_path, bridge, ext_id = sys.argv[1], sys.argv[2], sys.argv[3]
payload = {
    "name": "james0507.activity",
    "description": "Live Activity browser-tab media bridge",
    "path": bridge,
    "type": "stdio",
    "allowed_origins": [f"chrome-extension://{ext_id}/"],
}
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(manifest_path), suffix=".tmp")
try:
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, indent=2)
    os.replace(tmp, manifest_path)
finally:
    if os.path.exists(tmp):
        os.unlink(tmp)
PY
  echo "wrote $manifest"
done

if [[ "$action" != "--uninstall" ]]; then
  cat <<EOF

One more step per browser (Chrome will not install unpacked extensions
any other way):

  1. Open chrome://extensions (chromium://, brave://, edge://, vivaldi:// …)
  2. Turn on Developer mode
  3. Click "Load unpacked" and choose:
     $plugin_dir/browser-extension
  4. The extension id should read: $ext_id

For file:// pages, also toggle the extension's "Allow access to file
URLs" setting. Until the extension is loaded, the badge simply uses
the browser's aggregated MPRIS player as before.
EOF
fi
