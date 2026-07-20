#!/bin/bash
set -euo pipefail

QUIET="${1:-}"
BASE_URL="${INSTAKEEP_BASE_URL:-https://instakeep-troghx.netlify.app/extension}"
BASE_URL="${BASE_URL%/}"
INSTAKEEP_ROOT="${INSTAKEEP_ROOT:-$HOME/Library/Application Support/Instakeep}"
EXTENSION_ROOT="$INSTAKEEP_ROOT/Extension"
UPDATER_ROOT="$INSTAKEEP_ROOT/Updater"
UPDATER_SCRIPT="$UPDATER_ROOT/install-macos.command"
LAUNCH_AGENT="${INSTAKEEP_LAUNCH_AGENT:-$HOME/Library/LaunchAgents/com.instakeep.extension-updater.plist}"

say_step() {
  if [[ "$QUIET" != "--quiet" ]]; then printf '\033[36m[Instakeep]\033[0m %s\n' "$1"; fi
}

install_updater() {
  mkdir -p "$UPDATER_ROOT" "$(dirname "$LAUNCH_AGENT")"
  curl -fsSL "$BASE_URL/install-macos.command?t=$(date +%s)" -o "$UPDATER_SCRIPT.next"
  mv -f "$UPDATER_SCRIPT.next" "$UPDATER_SCRIPT"
  chmod +x "$UPDATER_SCRIPT"

  if [[ "${INSTAKEEP_SKIP_SCHEDULE:-0}" == "1" ]]; then return 0; fi

  cat > "$LAUNCH_AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.instakeep.extension-updater</string>
  <key>ProgramArguments</key><array><string>$UPDATER_SCRIPT</string><string>--quiet</string></array>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>900</integer>
  <key>StandardOutPath</key><string>$UPDATER_ROOT/update.log</string>
  <key>StandardErrorPath</key><string>$UPDATER_ROOT/update-error.log</string>
</dict></plist>
PLIST

  launchctl bootout "gui/$(id -u)" "$LAUNCH_AGENT" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$LAUNCH_AGENT" >/dev/null 2>&1 || true
}

installed_version() {
  if [[ ! -f "$EXTENSION_ROOT/release.json" ]]; then return 0; fi
  /usr/bin/plutil -extract version raw -o - "$EXTENSION_ROOT/release.json" 2>/dev/null || true
}

update_extension() {
  local temp_root latest_path zip_path stage_root latest_version expected_hash actual_hash current_version backup_root manifest_version
  temp_root="$(mktemp -d "${TMPDIR:-/tmp}/instakeep.XXXXXX")"
  latest_path="$temp_root/latest.json"
  zip_path="$temp_root/extension.zip"
  stage_root="$temp_root/stage"
  mkdir -p "$stage_root"
  trap 'rm -rf "$temp_root"' RETURN

  curl -fsSL "$BASE_URL/latest.json?t=$(date +%s)" -o "$latest_path"
  latest_version="$(/usr/bin/plutil -extract version raw -o - "$latest_path")"
  expected_hash="$(/usr/bin/plutil -extract sha256 raw -o - "$latest_path")"
  current_version="$(installed_version)"
  if [[ "$current_version" == "$latest_version" ]]; then
    say_step "La extension ya esta en v$current_version."
    return 0
  fi

  say_step "Descargando v$latest_version..."
  curl -fsSL "$BASE_URL/instakeep-extension.zip?t=$(date +%s)" -o "$zip_path"
  actual_hash="$(shasum -a 256 "$zip_path" | awk '{print $1}')"
  if [[ "$actual_hash" != "$expected_hash" ]]; then
    printf 'El hash SHA-256 del paquete no coincide.\n' >&2
    return 1
  fi

  ditto -x -k "$zip_path" "$stage_root"
  if [[ ! -f "$stage_root/manifest.json" ]]; then
    printf 'El ZIP no contiene manifest.json.\n' >&2
    return 1
  fi
  manifest_version="$(/usr/bin/plutil -extract version raw -o - "$stage_root/manifest.json")"
  if [[ "$manifest_version" != "$latest_version" ]]; then
    printf 'El ZIP contiene v%s, pero latest.json anuncia v%s.\n' "$manifest_version" "$latest_version" >&2
    return 1
  fi

  mkdir -p "$INSTAKEEP_ROOT"
  backup_root="$EXTENSION_ROOT.backup"
  [[ ! -e "$backup_root" ]] || rm -rf "$backup_root"
  [[ ! -e "$EXTENSION_ROOT" ]] || mv "$EXTENSION_ROOT" "$backup_root"
  if mv "$stage_root" "$EXTENSION_ROOT"; then
    [[ ! -e "$backup_root" ]] || rm -rf "$backup_root"
  else
    [[ ! -e "$backup_root" ]] || mv "$backup_root" "$EXTENSION_ROOT"
    return 1
  fi
  say_step "Actualizada a v$latest_version. Brave la recargara automaticamente."
}

install_updater
update_extension

if [[ "$QUIET" != "--quiet" ]]; then
  printf '%s' "$EXTENSION_ROOT" | pbcopy
  printf '\n\033[32mCarpeta copiada al portapapeles:\033[0m\n%s\n' "$EXTENSION_ROOT"
  printf '\033[33mAbre brave://extensions, activa Developer mode y usa Load unpacked una sola vez.\033[0m\n'
  open -R "$EXTENSION_ROOT/manifest.json"
  read -r -p "Presiona Enter para cerrar"
fi
