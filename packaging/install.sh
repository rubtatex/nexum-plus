#!/bin/bash
# Installs, updates or removes Nexum+ on Debian and Raspberry Pi OS (64-bit).
#
#   curl -fsSL https://github.com/rubtatex/nexum-plus/releases/latest/download/install.sh | sudo bash
#   curl -fsSL <the same address> | sudo bash -s -- --port 8080 --yes
#
# Nothing runs before the last line: a download cut in the middle does nothing. What belongs to the service is only ever touched
# as the user of the service: as root, a link it had left there would lead anywhere.
set -euo pipefail

usage() {
  cat <<'TEXT'
Usage: install.sh [options]

  --port <number>     Port of the web interface. Asked otherwise, 80 by default.
  --version <x.y.z>   Install this version instead of the latest one.
  --yes               Do not ask anything that has a usual answer.
  --uninstall         Remove Nexum+. Its data and settings stay.
  --purge             With --uninstall: also delete the data, after having asked. Never without a terminal.
  --help              Show this.

NEXUM_INSTALL_PORT, NEXUM_INSTALL_VERSION and NEXUM_INSTALL_YES=1 say the same as the first three.
TEXT
}

# --- Talking

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() {
  printf '\nError: %s\n' "$1" >&2
  shift
  if [ "$#" -gt 0 ]; then printf '%s\n' "$@" >&2; fi
  exit 1
}

# The script itself comes through the standard input when it is piped: answers come from the terminal.
open_terminal() {
  has_terminal=no
  if { exec 3<"$terminal"; } 2>/dev/null; then has_terminal=yes; fi
}

# ask <question> <usual answer>: the answer is in $answer
ask() {
  answer=$2
  if [ "$has_terminal" = no ]; then return 0; fi
  printf '%s ' "$1"
  IFS= read -r answer <&3 || die 'No answer.'
  answer=${answer:-$2}
}

# confirm <question> <y or n, when nothing is answered or there is no terminal>
confirm() {
  if [ "$assume_yes" = yes ]; then return 0; fi
  while :; do
    if [ "$2" = y ]; then ask "$1 [Y/n]" y; else ask "$1 [y/N]" n; fi
    case $answer in
      [yY] | [yY][eE][sS]) return 0 ;;
      [nN] | [nN][oO]) return 1 ;;
    esac
    say 'Please answer y or n.'
  done
}

# --- Small helpers

has() { command -v "$1" >/dev/null 2>&1; }
as_service() { runuser -u "$service_user" -- "$@"; }
is_version() { [[ ${#1} -le 40 && $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9a-z.-]+)?$ ]]; }
is_port() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }

# is_later <version> <other>: a trial comes before the version it announces, which `~` tells `sort`
is_later() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sed 's/-/~/' | sort -V | tail -n 1 | sed 's/~/-/')" = "$1" ]
}

# setting <name>: what the settings say
setting() {
  if [ -f "$config/nexum-plus.env" ]; then sed -n "s/^$1=//p" "$config/nexum-plus.env" | tail -n 1 | tr -d '\r"'; fi
}

# json_text <file> <key>: of the small files a release has
json_text() { sed -n "s/.*\"$2\": *\"\([^\"]*\)\".*/\1/p" "$1" | head -n 1; }

# fetch <address> <file> <shown or silent>
fetch() {
  local options=(-fL --retry 2 --connect-timeout 20 --proto "=$protocol" --proto-redir "=$protocol")
  if [ "$3" = shown ] && [ "$has_terminal" = yes ]; then options+=(--progress-bar); else options+=(-sS); fi
  curl "${options[@]}" -o "$2" -- "$1"
}

on_exit() {
  local code=$?
  trap - EXIT
  if [ "$is_stopped" = yes ]; then
    warn 'starting Nexum+ again as it was'
    systemctl start "$unit" || true
  fi
  if [ -n "$workspace" ]; then rm -rf -- "${workspace:?}"; fi
  if [ "$has_staging" = yes ]; then as_service rm -rf -- "${prefix:?}/versions/.installer" || true; fi
  exit "$code"
}

# --- Checks

check_machine() {
  [ "$(id -u)" = 0 ] || die 'This has to run as root.' 'Put "sudo" in front of "bash".'
  [ "$(uname -s)" = Linux ] || die 'Nexum+ is made for Linux.'
  [ -d "$root/run/systemd/system" ] || die 'This system is not started by systemd, which Nexum+ needs to run as a service.'
  local tool missing=''
  for tool in awk cat chmod chown curl cut df getconf getent grep gzip head mktemp mv runuser sed sha256sum sort systemctl tail tar tr useradd usermod; do
    has "$tool" || missing="$missing $tool"
  done
  [ -z "$missing" ] || die "These commands are missing:$missing" 'On Debian: apt install curl tar gzip coreutils util-linux passwd'
}

check_system() {
  local machine userland='' id='' release='' name='' glibc
  machine=$(uname -m)
  if has dpkg; then userland=$(dpkg --print-architecture); fi
  # Raspberry Pi OS 32-bit may well have a 64-bit kernel: what counts is the rest.
  case $userland:$machine in
    armhf:* | armel:* | :armv*) die 'This is a 32-bit system, and Nexum+ needs a 64-bit one.' \
      'On a Raspberry Pi 3, 4, 5 or Zero 2 W: write "Raspberry Pi OS (64-bit)" to the card with Raspberry Pi Imager.' \
      'Older ones cannot run it.' ;;
    arm64:* | :aarch64 | :arm64) arch=arm64 ;;
    amd64:* | :x86_64) arch=x64 ;;
    *) die "Nexum+ is not made for this processor (${userland:-$machine}), only for arm64 and x64." ;;
  esac

  glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | awk '{ print $2 }') || glibc=''
  if [ -z "$glibc" ]; then die 'This system does not use glibc, which Nexum+ needs.'; fi
  if [ "$(printf '%s\n2.28\n' "$glibc" | sort -V | head -n 1)" != 2.28 ]; then die "This system is too old: it has glibc $glibc, and 2.28 is needed."; fi

  if [ -f "$root/etc/os-release" ]; then
    id=$(sed -n 's/^ID=//p' "$root/etc/os-release" | tr -d '"')
    release=$(sed -n 's/^VERSION_ID=//p' "$root/etc/os-release" | tr -d '"')
    name=$(sed -n 's/^PRETTY_NAME=//p' "$root/etc/os-release" | tr -d '"')
  fi
  case $id:$release in
    debian:12 | debian:13) ;;
    *)
      warn "Nexum+ was never tried on ${name:-this system}, only on Debian and Raspberry Pi OS 12 and 13."
      confirm 'Try all the same?' n || die 'Nothing was changed.' '--yes goes on without asking.' ;;
  esac
}

# require_room <folder> <MB>
require_room() {
  local folder=$1 free
  while [ ! -d "$folder" ]; do folder=$(dirname -- "$folder"); done
  free=$(df -Pk -- "$folder" | awk 'NR == 2 { print int($4 / 1024) }')
  if [ "${free:-0}" -lt "$2" ]; then die "Not enough room in $folder: ${free:-0} MB free, $2 MB needed."; fi
}

# What listens on a port, in $holder. Fails when nothing does.
find_holder() {
  holder='another program'
  if has ss; then
    local line
    line=$(ss -H -l -t -n -p "sport = :$1" 2>/dev/null | head -n 1) || line=''
    [ -n "$line" ] || return 1
    if [[ $line =~ \(\(\"([^\"]+)\",pid=([0-9]+) ]]; then holder="\"${BASH_REMATCH[1]}\" (process ${BASH_REMATCH[2]})"; fi
    return 0
  fi
  (exec 4<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

choose_port() {
  local present usual may_ask=yes
  if [ "$has_terminal" = no ] || [ "$assume_yes" = yes ]; then may_ask=no; fi
  present=$(setting NEXUM_PORT)
  is_port "$present" || present=''
  usual=${present:-80}
  while :; do
    if [ -z "$port" ]; then
      port=$usual
      if [ "$may_ask" = yes ]; then
        ask "Port of the web interface, from 1 to 65535 [$usual]:" "$usual"
        port=$answer
      fi
    fi
    if ! is_port "$port"; then
      say "\"$port\" is not a port."
    elif [ -n "$installed" ] && [ "$port" = "$present" ]; then
      return 0
    elif find_holder "$port"; then
      if [ "$may_ask" = no ]; then die "Port $port is already used by $holder." 'Choose another one with --port.'; fi
      say "Port $port is already used by $holder. Choose another one, such as 8080, or stop that program first."
      usual=8080
    else
      return 0
    fi
    port=''
  done
}

# --- Downloading

find_version() {
  local place
  workspace=$(mktemp -d)
  if [ -n "$wanted" ]; then place=download/v$wanted; else place=latest/download; fi
  fetch "$releases/$place/SHA256SUMS" "$workspace/SHA256SUMS" silent ||
    die "Could not read the list of files of ${wanted:-the latest version}." "Check the internet connection, and that it exists: $releases"
  version=$(sed -n "s/^[0-9a-f]\{64\} [ *]nexum-plus-\(.*\)-linux-$arch\.tar\.gz\$/\1/p" "$workspace/SHA256SUMS" | head -n 1)
  is_version "$version" || die "This release has nothing for this machine ($arch)."
  if [ -n "$wanted" ] && [ "$version" != "$wanted" ]; then die "This release holds $version instead of $wanted."; fi
}

# The archive is only opened once it is known to be the one that was published.
download() {
  local name=nexum-plus-$version-linux-$arch.tar.gz expected actual minimum
  archive=$workspace/archive.tar.gz
  step "Downloading Nexum+ $version"
  fetch "$releases/download/v$version/$name" "$archive" shown || die 'The download failed.' 'Nothing was changed: run this again.'
  expected=$(awk -v name="$name" '{ sub(/^\*/, "", $2) } $2 == name { print $1; exit }' "$workspace/SHA256SUMS")
  actual=$(sha256sum <"$archive" | cut -d' ' -f1)
  if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
    die 'The file received is not the one that was published: its SHA-256 differs.' 'Nothing was changed. Run this again; if it goes on, tell the project.'
  fi
  # Nothing but files and folders, that stay where they are put.
  tar -tvzf "$archive" >"$workspace/content" || die 'The archive cannot be read.' 'Nothing was changed.'
  tar -tzf "$archive" >"$workspace/names"
  if grep -qv '^[-d]' "$workspace/content" || grep -qE '^/|(^|/)\.\.(/|$)' "$workspace/names"; then
    die 'The archive holds something it should not.' 'Nothing was changed.'
  fi
  mkdir "$workspace/own"
  tar -xzf "$archive" -C "$workspace/own" --no-same-owner release.json packaging/run packaging/nexum-plus.service ||
    die 'The archive does not hold a version of Nexum+.' 'Nothing was changed.'
  minimum=$(json_text "$workspace/own/release.json" minimumVersion)
  if [ -n "$installed" ] && is_version "$minimum" && is_later "$minimum" "$installed"; then
    die "Version $version cannot follow $installed directly." "Install $minimum first: add --version $minimum"
  fi
}

# --- Installing

create_user() {
  local group
  if getent passwd "$service_user" >/dev/null; then
    if [ "$(getent passwd "$service_user" | cut -d: -f3)" -ge 1000 ]; then
      die "The user \"$service_user\" already exists and is someone's account." 'Nexum+ needs this name for its service.'
    fi
  else
    useradd --system --user-group --home-dir "$data" --no-create-home --shell /usr/sbin/nologin "$service_user"
  fi
  # Serial ports, then sound cards. Bluetooth is reached with a capability of the service.
  for group in dialout audio; do
    if getent group "$group" >/dev/null; then usermod -a -G "$group" "$service_user"; fi
  done
}

create_folders() {
  mkdir -p -- "$prefix" "$prefix/versions" "$data" "$config"
  chmod 755 "$prefix" "$config"
  chown "$service_user:$service_user" "$prefix/versions" "$data"
  chmod 700 "$prefix/versions" "$data"
}

# Unpacks as the service, which will have to do the same by itself.
stage_version() {
  has_staging=yes
  as_service rm -rf -- "${prefix:?}/versions/.installer"
  as_service mkdir -p -- "$prefix/versions/.installer/content"
  as_service tar -xzf - -C "$prefix/versions/.installer/content" --no-same-owner <"$archive"
  as_service "$prefix/versions/.installer/content/bin/node" --version >/dev/null ||
    die 'This version does not run on this machine.' 'What is above says why.'
}

settle_version() {
  as_service rm -rf -- "${prefix:?}/versions/${version:?}"
  as_service mv -- "$prefix/versions/.installer/content" "$prefix/versions/$version"
}

write_current() {
  # shellcheck disable=SC2016 # for the other shell
  as_service sh -c 'printf "%s\n" "$2" >"$1.new" && mv -f -- "$1.new" "$1"' sh "$prefix/versions/current" "$version"
}

# write_file <path> <mode>: from the standard input, in one step
write_file() {
  cat >"$1.new"
  chmod "$2" "$1.new"
  mv -f -- "$1.new" "$1"
}

write_settings() {
  local file=$config/nexum-plus.env
  if [ -f "$file" ]; then
    { grep -v '^NEXUM_PORT=' "$file" || true; say "NEXUM_PORT=$port"; } | write_file "$file" 644
  else
    write_file "$file" 644 <<TEXT
# Settings of Nexum+. After a change: sudo systemctl restart $unit
# 127.0.0.1 to be reached from this machine only.
NEXUM_HOST=0.0.0.0
NEXUM_DATA_PATH=$data
# Other names this machine is reached by, separated by commas.
#NEXUM_ALLOWED_HOSTS=nexum.example.org
NEXUM_PORT=$port
TEXT
  fi
}

write_service() {
  write_file "$prefix/run" 755 <"$workspace/own/packaging/run"
  sed -e "s|@USER@|$service_user|g" -e "s|@CONFIG@|$config|g" -e "s|@PREFIX@|$prefix|g" -e "s|@DATA@|$data|g" \
    "$workspace/own/packaging/nexum-plus.service" | write_file "$units/$unit.service" 644
  systemctl daemon-reload
}

is_answering() { curl -fsS -o /dev/null --max-time 5 --noproxy '*' "http://$1:$port/" 2>/dev/null; }

# Where this machine reaches it
own_host() {
  local host
  host=$(setting NEXUM_HOST)
  case $host in '' | 0.0.0.0 | ::) host=127.0.0.1 ;; *:*) host="[$host]" ;; esac
  say "$host"
}

# Until it answers and, after an update, until it is sure to stay.
wait_for_service() {
  local host waited=0
  host=$(own_host)
  step 'Waiting for Nexum+ to answer'
  while as_service test -e "$data/updates/pending" || ! is_answering "$host"; do
    if [ "$waited" -ge "$patience" ]; then
      die "Nexum+ does not answer after $patience seconds." "It may still be starting. What it says: sudo journalctl -u $unit -n 50"
    fi
    sleep 1
    waited=$((waited + 1))
  done
}

# The name it answers for on the local network, in $network_name: empty when it has none. Asking whether the name is free takes
# it a moment.
find_network_name() {
  local host waited=0
  network_name=''
  host=$(own_host)
  while [ "$waited" -lt 10 ]; do
    curl -fsS -o "$workspace/status" --max-time 5 --noproxy '*' "http://$host:$port/api/v1/onboarding" 2>/dev/null || return 0
    if [ "$(json_text "$workspace/status" state)" != probing ]; then break; fi
    sleep 1
    waited=$((waited + 1))
  done
  network_name=$(json_text "$workspace/status" host)
  # It ends up on the screen of root.
  [[ $network_name =~ ^[a-z0-9-]+\.local$ ]] || network_name=''
}

# show_addresses <first, kept or later>
show_addresses() {
  local suffix='' address name network_name
  find_network_name
  if [ "$port" != 80 ]; then suffix=:$port; fi
  say ''
  say "Nexum+ $version is running. Open one of these addresses in a browser:"
  say ''
  name=$(hostname 2>/dev/null | cut -d. -f1) || name=''
  if [ -n "$network_name" ]; then say "  http://$network_name$suffix"; fi
  if [ -n "$name" ] && [ "$name.local" != "$network_name" ] && systemctl is-active --quiet avahi-daemon; then say "  http://$name.local$suffix"; fi
  for address in $(hostname -I 2>/dev/null || true); do
    case $address in
      fe80:*) ;;
      *:*) say "  http://[$address]$suffix" ;;
      *) say "  http://$address$suffix" ;;
    esac
  done
  say ''
  if [ "$1" = first ]; then say 'The first person to open it becomes the administrator: do it now.'; fi
  if [ "$1" = kept ]; then say "The data found in $data is used: its accounts work as before."; fi
  say "What it says:     sudo journalctl -u $unit -f"
  say "Its settings:     $config/nexum-plus.env"
}

install_first() {
  # Data kept by an earlier removal has its administrator already.
  local had_data=no
  if [ -e "$data/nexum.db" ]; then had_data=yes; fi
  say ''
  say 'This will:'
  say "  - download Nexum+ $version ($arch) from ${releases#*://}"
  say "  - put it in $prefix, and its data in $data"
  say "  - create the system user \"$service_user\", which may only use serial ports, Bluetooth and sound"
  say "  - start it now and each time this machine starts, on port $port"
  say 'Nothing is compiled, and no other program is changed.'
  say ''
  confirm 'Continue?' y || die 'Nothing was changed.'
  download
  step 'Installing'
  create_user
  create_folders
  stage_version
  settle_version
  write_current
  write_settings
  write_service
  systemctl enable "$unit"
  systemctl restart "$unit"
  wait_for_service
  if [ "$had_data" = yes ]; then show_addresses kept; else show_addresses first; fi
}

install_later() {
  local present
  say ''
  say "Nexum+ $installed is installed. This will update it to $version, on port $port."
  say 'It stops for a moment: devices go to their safe values. The data is saved first, and if the new version does not'
  say 'work the present one comes back.'
  say ''
  confirm 'Continue?' y || die 'Nothing was changed.'
  download
  step 'Updating'
  create_user
  create_folders
  stage_version
  # Only now: until here it goes on working.
  is_stopped=yes
  systemctl stop "$unit"
  settle_version
  as_service env NEXUM_DATA_PATH="$data" NEXUM_VERSIONS_PATH="$prefix/versions" \
    "$prefix/versions/$version/bin/node" "$prefix/versions/$version/packages/core/dist/update/cli.js" "$installed" "$version" ||
    die 'The data could not be saved: nothing was changed.'
  write_settings
  write_service
  is_stopped=no
  systemctl enable "$unit"
  systemctl start "$unit"
  wait_for_service
  present=$(as_service head -n 1 -- "$prefix/versions/current")
  if [ "$present" != "$version" ]; then
    die "Version $version did not work: $installed is back, with its data." "What happened: sudo journalctl -u $unit -n 100"
  fi
  show_addresses later
}

change_settings() {
  say "Nexum+ $version is already installed."
  if [ "$port" = "$(setting NEXUM_PORT)" ]; then
    say 'There is nothing to do.'
    return 0
  fi
  confirm "Move it to port $port? It restarts, and devices go to their safe values." y || die 'Nothing was changed.'
  write_settings
  systemctl restart "$unit"
  wait_for_service
  show_addresses later
}

# --- Removing

uninstall() {
  if [ ! -d "$prefix" ] && [ ! -f "$units/$unit.service" ]; then
    if [ "$purge" = no ] || [ ! -d "$data" ]; then die 'Nexum+ is not installed.'; fi
  fi
  if [ "$purge" = yes ]; then
    # Before anything is done, and whatever --yes says.
    [ "$has_terminal" = yes ] || die 'Deleting the data needs a terminal, to be asked for.' 'Nothing was changed.'
    say "This removes Nexum+ and deletes everything in $data: accounts, devices, automations, history and backups."
    say 'It cannot be undone.'
    ask 'Type "delete" to go on:' ''
    [ "$answer" = delete ] || die 'Nothing was changed.'
  else
    say "This removes Nexum+. Its data stays in $data, and its settings in $config."
    confirm 'Continue?' y || die 'Nothing was changed.'
  fi
  step 'Removing'
  if [ -f "$units/$unit.service" ]; then
    systemctl disable --now "$unit"
    rm -f -- "${units:?}/${unit:?}.service"
    systemctl daemon-reload
  fi
  rm -rf -- "${prefix:?}"
  if [ "$purge" = yes ]; then
    rm -rf -- "${data:?}" "${config:?}"
    if getent passwd "$service_user" >/dev/null; then userdel "$service_user"; fi
    say 'Nexum+ and its data are gone.'
  else
    say 'Nexum+ is gone. To delete what is left, run this again with --uninstall --purge.'
  fi
}

# ---

main() {
  # What follows reads the output of commands.
  export LC_ALL=C
  umask 022
  cd /

  # Another root is only to try this script. So are the two that follow.
  root=${NEXUM_INSTALL_ROOT:-}
  terminal=${NEXUM_INSTALL_TERMINAL:-/dev/tty}
  patience=${NEXUM_INSTALL_PATIENCE:-240}
  prefix=${NEXUM_INSTALL_PREFIX:-$root/opt/nexum-plus}
  config=${NEXUM_INSTALL_CONFIG:-$root/etc/nexum-plus}
  units=${NEXUM_INSTALL_UNITS:-$root/etc/systemd/system}
  unit=nexum-plus
  service_user=nexum
  port=${NEXUM_INSTALL_PORT:-}
  wanted=${NEXUM_INSTALL_VERSION:-}
  assume_yes=no
  if [ "${NEXUM_INSTALL_YES:-}" = 1 ]; then assume_yes=yes; fi
  action=install purge=no
  workspace='' installed='' version='' archive='' arch='' answer='' holder='' is_stopped=no has_staging=no

  while [ "$#" -gt 0 ]; do
    case $1 in
      --port | --version)
        [ "$#" -ge 2 ] || die "$1 needs a value."
        if [ "$1" = --port ]; then port=$2; else wanted=${2#v}; fi
        shift ;;
      --yes) assume_yes=yes ;;
      --uninstall) action=uninstall ;;
      --purge) purge=yes ;;
      --help) usage; return 0 ;;
      *) usage >&2; die "Unknown option: $1" ;;
    esac
    shift
  done
  if [ "$purge" = yes ] && [ "$action" = install ]; then die '--purge goes with --uninstall.'; fi
  if [ -n "$wanted" ] && ! is_version "$wanted"; then die "\"$wanted\" is not a version such as 1.0.0."; fi
  if [ -n "$port" ] && ! is_port "$port"; then die "\"$port\" is not a port: it goes from 1 to 65535."; fi

  local repository=${NEXUM_INSTALL_REPOSITORY:-rubtatex/nexum-plus} path
  [[ $repository =~ ^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$ ]] || die 'NEXUM_INSTALL_REPOSITORY must be owner/name.'
  protocol=https
  releases=https://github.com/$repository/releases
  if [ -n "${NEXUM_DEV_GITHUB:-}" ]; then
    [[ $NEXUM_DEV_GITHUB =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || die 'NEXUM_DEV_GITHUB must be an address of this machine.'
    protocol=http
    releases=$NEXUM_DEV_GITHUB/web/$repository/releases
  fi

  open_terminal
  trap on_exit EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  check_machine
  data=$(setting NEXUM_DATA_PATH)
  data=${data:-${NEXUM_INSTALL_DATA:-$root/var/lib/nexum-plus}}
  # They are written in other files, and deleted with all they hold: at least two levels, and nothing strange.
  for path in "$prefix" "$config" "$units" "$data"; do
    [[ $path =~ ^(/[A-Za-z0-9_][A-Za-z0-9._-]*){2,}$ ]] || die "The folder \"$path\" cannot be used."
  done
  if [ "$action" = uninstall ]; then
    uninstall
    return 0
  fi

  say 'Nexum+ installer'
  check_system
  require_room "$prefix" 500
  require_room "$data" 200
  require_room "${TMPDIR:-/tmp}" 100
  if [ -d "$prefix/versions" ] && getent passwd "$service_user" >/dev/null; then
    installed=$(as_service head -n 1 -- "$prefix/versions/current" 2>/dev/null | tr -d '\r') || installed=''
    is_version "$installed" || installed=''
  fi
  find_version
  if [ -n "$installed" ] && is_later "$installed" "$version"; then
    die "Nexum+ $installed is installed, which is later than $version." 'To return to the version before, use its interface.'
  fi
  choose_port
  if [ -n "$installed" ] && [ "$installed" != "$version" ]; then
    install_later
  elif [ -n "$installed" ] && as_service test -x "$prefix/versions/$version/bin/node" && as_service test -f "$prefix/versions/$version/release.json"; then
    change_settings
  else
    install_first
  fi
}

main "$@"
