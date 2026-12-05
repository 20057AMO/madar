#!/usr/bin/env bash
set -euo pipefail

REPO="https://github.com/20057AMO/madar.git"
BRANCH="main"
SYSTEMD=1
PROD_TLS=0
MADAR_DOMAIN="${MADAR_DOMAIN:-}"
MADAR_EMAIL="${MADAR_EMAIL:-}"
MADAR_LAN_IP="${MADAR_LAN_IP:-}"
CERTBOT_WEBROOT="${MADAR_WEBROOT:-/var/www/certbot}"
NGINX_CONF="${MADAR_NGINX_CONF:-/etc/nginx/conf.d/madar.conf}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_DEFAULT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
SYSTEMD_UNIT="${MADAR_SYSTEMD_UNIT:-/etc/systemd/system/madar.service}"
PORT_MANAGER_SYSTEMD_UNIT="${MADAR_PORT_MANAGER_SYSTEMD_UNIT:-/etc/systemd/system/madar-port-manager.service}"
PORT_MANAGER_TOKEN_FILE="${MADAR_PORT_MANAGER_TOKEN_FILE:-/etc/madar-port-manager.token}"
CERTBOT_SERVICE_UNIT="${MADAR_CERTBOT_SERVICE_UNIT:-/etc/systemd/system/certbot-renew.service}"
CERTBOT_TIMER_UNIT="${MADAR_CERTBOT_TIMER_UNIT:-/etc/systemd/system/certbot-renew.timer}"
PID1_DIR="${MADAR_SYSTEMD_PID1_DIR:-/run/systemd/system}"

help() {
  cat <<'EOF'
Usage: install.sh [options]

Options:
  --dir PATH      Install path (default: $MADAR_DIR or the current Madar checkout directory)
  --branch NAME   Branch to use when cloning the repository (default: main)
  --prod-tls      Install production deployment behind nginx with TLS and bind the app to 127.0.0.1
  --domain NAME   Certificate domain, required with --prod-tls (or MADAR_DOMAIN)
  --email ADDR    Let's Encrypt email, required with --prod-tls (or MADAR_EMAIL)
  --lan-ip IP     Public IPv4 address for :4097 (or MADAR_LAN_IP; auto-detected; 10.*, 172.16-31.*, 192.168.* ranges are rejected)
  --no-systemd    Skip systemd unit installation (does not work with --prod-tls)
  --help          Show this help
EOF
}

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
info() { printf '%s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }

valid_path_text() {
  [[ -n "$1" && "$1" != *[$'\x01'-$'\x1f']* && "$1" != *$'\x7f'* ]]
}

valid_domain() {
  [[ "$1" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$ ]] || return 1
  [[ "$1" != "madar.example.com" ]] || return 1
  return 0
}

valid_email() {
  [[ "$1" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$ ]] || return 1
  [[ "$1" != "admin@madar.example.com" ]] || return 1
  return 0
}

valid_ipv4() {
  local IFS=. o1 o2 o3 o4 octet
  [[ "$1" =~ ^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$ ]] || return 1
  IFS=. read -r o1 o2 o3 o4 <<< "$1"
  for octet in "$o1" "$o2" "$o3" "$o4"; do
    (( 10#$octet <= 255 )) || return 1
  done
  (( 10#$o1 != 0 && 10#$o1 != 127 && 10#$o1 < 224 )) || return 1
  [[ "$1" != 169.254.* ]] || return 1
  [[ "$1" != 100.64.* ]] || return 1
  (( 10#$o1 != 10 )) || return 1
  (( 10#$o1 != 172 || 10#$o2 < 16 || 10#$o2 > 31 )) || return 1
  (( 10#$o1 != 192 || 10#$o2 != 168 )) || return 1
  return 0
}

detect_lan_ip() {
  command -v ip >/dev/null 2>&1 || return 1
  local dev
  dev="$(ip -4 -o route show default 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i == "dev") { print $(i + 1); exit } }')"
  [[ -n "$dev" ]] || return 1
  ip -4 -o addr show dev "$dev" scope global 2>/dev/null | awk '{ split($4, a, "/"); print a[1]; exit }'
}

looks_like_repo() {
  [[ -f "$1/docker-compose.yml" && -f "$1/scripts/install.sh" ]]
}

require_repo_layout() {
  looks_like_repo "$1" || die "Path $1 is not a valid Madar checkout; docker-compose.yml and scripts/install.sh are required."
}

canonical_origin() {
  local norm="$1"
  while [[ "$norm" == */ ]]; do norm="${norm%/}"; done
  norm="${norm%.git}"
  while [[ "$norm" == */ ]]; do norm="${norm%/}"; done
  case "$norm" in
    git@github.com:*) norm="${norm#git@github.com:}" ;;
    https://github.com/*) norm="${norm#https://github.com/}" ;;
    http://github.com/*) norm="${norm#http://github.com/}" ;;
    github.com/*) norm="${norm#github.com/}" ;;
  esac
  printf '%s' "$norm"
}

DIR=''
if [[ -n "${MADAR_DIR:-}" ]]; then
  valid_path_text "$MADAR_DIR" || die "MADAR_DIR is empty or contains control characters."
  DIR="$MADAR_DIR"
elif looks_like_repo "$REPO_DEFAULT"; then
  DIR="$REPO_DEFAULT"
elif looks_like_repo "$PWD"; then
  DIR="$PWD"
fi

while (($#)); do
  case "$1" in
    --dir)
      (($# >= 2)) || die "Option --dir requires a path."
      valid_path_text "$2" || die "The path passed to --dir is empty or contains control characters."
      DIR="$2"
      shift 2
      ;;
    --dir=*)
      DIR="${1#*=}"
      valid_path_text "$DIR" || die "The path passed to --dir is empty or contains control characters."
      shift
      ;;
    --branch)
      (($# >= 2)) || die "Option --branch requires a branch name."
      BRANCH="$2"
      shift 2
      ;;
    --branch=*)
      BRANCH="${1#*=}"
      shift
      ;;
    --prod-tls)
      PROD_TLS=1
      shift
      ;;
    --domain)
      (($# >= 2)) || die "Option --domain requires a domain."
      MADAR_DOMAIN="$2"
      shift 2
      ;;
    --domain=*)
      MADAR_DOMAIN="${1#*=}"
      shift
      ;;
    --email)
      (($# >= 2)) || die "Option --email requires an email address."
      MADAR_EMAIL="$2"
      shift 2
      ;;
    --email=*)
      MADAR_EMAIL="${1#*=}"
      shift
      ;;
    --lan-ip)
      (($# >= 2)) || die "Option --lan-ip requires an IPv4 address."
      MADAR_LAN_IP="$2"
      shift 2
      ;;
    --lan-ip=*)
      MADAR_LAN_IP="${1#*=}"
      shift
      ;;
    --no-systemd)
      SYSTEMD=0
      shift
      ;;
    --help|-h)
      help
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n' "$1" >&2
      help >&2
      exit 1
      ;;
  esac
done

[[ -n "$DIR" ]] || die "Could not determine the install path automatically. Specify it explicitly: bash scripts/install.sh --dir /path/to/madar"

for tool in git docker curl awk grep cut tr; do
  command -v "$tool" >/dev/null 2>&1 || die "Required tool $tool is not installed. Install it and run again."
done
docker compose version >/dev/null 2>&1 || die "Docker Compose plugin is not available. Use Docker Engine 24+ or Docker Desktop with Compose v2."

detect_systemd() {
  (( SYSTEMD )) || return 0
  if [[ ! -d "$PID1_DIR" ]]; then
    SYSTEMD=0
    warn "systemd was not detected as PID 1; Madar will be installed and started now, but boot-unit installation will be skipped."
    return 0
  fi
  if ! command -v systemctl >/dev/null 2>&1; then
    SYSTEMD=0
    warn "systemctl is not available even though systemd was detected; boot-unit installation will be skipped."
    return 0
  fi
  if [[ "$(id -u)" -eq 0 ]]; then
    local state
    state="$(systemctl is-system-running 2>/dev/null || true)"
    if [[ "$state" == "offline" ]]; then
      SYSTEMD=0
      warn "systemd is in offline state; boot-unit installation will be skipped."
    fi
  fi
}
detect_systemd

if (( PROD_TLS )); then
  (( SYSTEMD )) || die "--prod-tls mode requires systemd to install nginx and the renewal unit."
  [[ "$(id -u)" -eq 0 ]] || die "--prod-tls mode requires root privileges to install nginx, certificates, and systemd units."
  valid_domain "$MADAR_DOMAIN" || die "The --domain value is invalid or is still madar.example.com."
  valid_email "$MADAR_EMAIL" || die "The --email value is invalid or is still admin@madar.example.com."
  for tool in ip install nginx certbot systemctl; do
    command -v "$tool" >/dev/null 2>&1 || die "Required tool $tool is needed for --prod-tls mode."
  done
  if [[ -z "$MADAR_LAN_IP" ]]; then
    MADAR_LAN_IP="$(detect_lan_ip || true)"
  fi
  valid_ipv4 "$MADAR_LAN_IP" || die "Could not determine a valid public IPv4 address; pass it via --lan-ip or MADAR_LAN_IP."
fi

if [[ ! -e "$DIR" ]]; then
  info "Cloning Madar into: $DIR"
  mkdir -p "$(dirname "$DIR")"
  git clone --branch "$BRANCH" -- "$REPO" "$DIR" || die "Failed to clone the repository."
  require_repo_layout "$DIR"
elif [[ -d "$DIR" ]]; then
  require_repo_layout "$DIR"
  [[ -d "$DIR/.git" || -f "$DIR/.git" ]] || die "Path $DIR is not a Madar Git checkout."
  origin_url="$(git -C "$DIR" config --get remote.origin.url 2>/dev/null || true)"
  [[ "$(canonical_origin "$origin_url")" == "20057AMO/madar" ]] || die "The repository at $DIR is not the official 20057AMO/madar repository."
  if [[ -n "$(git -C "$DIR" status --porcelain)" ]]; then
    die "The checkout at $DIR has uncommitted changes. Update aborted; no Compose command was executed. Clean or move it, then run again."
  fi
  info "Updating the existing checkout in $DIR ..."
  git -C "$DIR" pull --ff-only || die "Fast-forward update failed (--ff-only). No Compose command was executed."
else
  die "Path $DIR exists but is not a directory."
fi

cd "$DIR"
INSTALL_DIR="$(pwd -P)"
UNIT_TEMPLATE="packaging/systemd/madar.service"
PORT_MANAGER_UNIT_TEMPLATE="packaging/systemd/madar-port-manager.service"
RENEW_SERVICE_TEMPLATE="packaging/systemd/certbot-renew.service"
RENEW_TIMER_TEMPLATE="packaging/systemd/certbot-renew.timer"
NGINX_CONF_DIR="$(dirname -- "$NGINX_CONF")"
[[ "$NGINX_CONF_DIR" == /* ]] || NGINX_CONF_DIR="$INSTALL_DIR/$NGINX_CONF_DIR"

COMPOSE_ARGS=(-f docker-compose.yml)
if (( PROD_TLS )); then
  COMPOSE_ARGS+=(-f docker-compose.prod-tls.yml)
fi
compose() { docker compose "${COMPOSE_ARGS[@]}" "$@"; }

check_unit_collision() {
  local existing
  [[ -f "$SYSTEMD_UNIT" ]] || return 0
  existing="$(awk '/^WorkingDirectory=/{sub(/^WorkingDirectory=/, ""); print; exit}' "$SYSTEMD_UNIT" 2>/dev/null || true)"
  if [[ -z "$existing" || "$existing" != "$INSTALL_DIR" ]]; then
    die "A madar.service unit pointing to a different install path already exists; only one Madar installation is allowed per host."
  fi
}

verify_systemd_install_dir() {
  local path="$INSTALL_DIR" stat_out uid mode
  while :; do
    if ! stat_out="$(stat -c '%u %a' "$path" 2>/dev/null)"; then
      die "Could not inspect ownership/permissions for path $path."
    fi
    read -r uid mode <<< "$stat_out"
    if [[ "$uid" != "0" ]] || (( (8#$mode & 8#022) != 0 )); then
      printf 'Unsafe path for a systemd unit running as root: %s (uid=%s, mode=%s)\n' "$path" "$uid" "$mode" >&2
      printf 'Fix it, then run again: sudo chown -R root:root %q && sudo chmod -R go-w %q\n' "$path" "$path" >&2
      die "Refused to install/enable the systemd unit because the install path is unsafe."
    fi
    [[ "$path" == "/" ]] && break
    path="$(dirname "$path")"
  done
}

if (( SYSTEMD )); then
  [[ -f "$UNIT_TEMPLATE" ]] || die "Unit template $UNIT_TEMPLATE was not found in $INSTALL_DIR."
  [[ -f "$PORT_MANAGER_UNIT_TEMPLATE" ]] || die "Unit template $PORT_MANAGER_UNIT_TEMPLATE was not found in $INSTALL_DIR."
  verify_systemd_install_dir
  check_unit_collision
  if [[ -f "$PORT_MANAGER_SYSTEMD_UNIT" ]]; then
    manager_wd="$(awk '/^WorkingDirectory=/{sub(/^WorkingDirectory=/, ""); gsub(/"/, ""); print; exit}' "$PORT_MANAGER_SYSTEMD_UNIT" 2>/dev/null || true)"
    [[ "$manager_wd" == "$INSTALL_DIR" ]] || die "A madar-port-manager.service unit pointing to a different install path already exists; only one Madar installation is allowed per host."
  fi
fi

if (( PROD_TLS )); then
  for file in docker-compose.prod-tls.yml deploy/nginx/madar.conf deploy/certbot/obtain.sh deploy/certbot/renew.sh scripts/check-prod-binding.sh "$RENEW_SERVICE_TEMPLATE" "$RENEW_TIMER_TEMPLATE"; do
    [[ -f "$file" ]] || die "Deployment file $file was not found in $INSTALL_DIR."
  done
fi

port_listening() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltn 2>/dev/null | awk -v p=":${port}" '$4 ~ (p "$") { found = 1 } END { exit !found }'
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP:"${port}" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 2
  fi
}

stack_running() {
  compose ps --status running --services 2>/dev/null | grep -qx app
}

env_port() {
  local file="$1" raw val
  [[ -f "$file" ]] || { printf '4097'; return; }
  raw="$(grep -m1 -E '^[[:space:]]*WSD_EMBED_PROXY_PORT=' "$file" | cut -d= -f2- || true)"
  val="${raw%%#*}"
  val="$(printf '%s' "$val" | tr -d " \t\r\n'\"")"
  printf '%s' "${val:-4097}"
}

env_dashboard_port() {
  local file="$1" raw val
  if [[ -n "${WSD_PORT+x}" ]]; then
    printf '%s' "${WSD_PORT:-3000}"
    return
  fi
  [[ -f "$file" ]] || { printf '3000'; return; }
  raw="$(grep -m1 -E '^[[:space:]]*WSD_PORT=' "$file" | cut -d= -f2- || true)"
  val="${raw%%#*}"
  val="$(printf '%s' "$val" | tr -d " \t\r\n'\"")"
  printf '%s' "${val:-3000}"
}

env_has_trusted_proxy_assignment() {
  local file="$1"
  [[ -f "$file" ]] || return 1
  grep -Eq '^[[:space:]]*(export[[:space:]]+)?(WSD_TRUSTED_PROXIES|WSD_TRUST_PROXY)[[:space:]]*=' "$file"
}

if [[ -L .env || ( -e .env && ! -f .env ) ]]; then
  die "An entry named .env exists in $INSTALL_DIR but is not a regular file; move or remove it, then run again."
fi
if [[ -f .env ]]; then
  info ".env already exists; it was not modified."
else
  [[ -f .env.example ]] || die ".env.example was not found in $INSTALL_DIR."
  ( umask 077; cp .env.example .env )
  info "Created .env from .env.example with restricted permissions, leaving JWT_SECRET empty."
fi

EMBED_PORT="$(env_port "$PWD/.env")"
[[ "$EMBED_PORT" =~ ^[0-9]+$ ]] && (( EMBED_PORT >= 1 && EMBED_PORT <= 65535 )) || die "WSD_EMBED_PROXY_PORT in .env is invalid; use a port number between 1 and 65535."
DASHBOARD_PORT="$(env_dashboard_port "$PWD/.env")"
[[ "$DASHBOARD_PORT" =~ ^[0-9]+$ ]] && (( DASHBOARD_PORT >= 1024 && DASHBOARD_PORT <= 65535 )) || die "WSD_PORT in .env is invalid; use a port number between 1024 and 65535."
(( DASHBOARD_PORT != EMBED_PORT )) || die "WSD_PORT must differ from WSD_EMBED_PROXY_PORT; each needs its own host port."
(( DASHBOARD_PORT != 48765 )) || die "Port 48765 is reserved for the Madar port-change manager."

if (( PROD_TLS )) && env_has_trusted_proxy_assignment "$PWD/.env"; then
  die 'Do not set WSD_TRUSTED_PROXIES or WSD_TRUST_PROXY in .env; the production overlay sets WSD_TRUSTED_PROXIES on its own after ports are secured. WSD_TRUST_PROXY is deprecated.'
fi

PORT_MANAGER_READY=0
PORT_MANAGER_BIND_HOST=''
if (( SYSTEMD )) && [[ "$(id -u)" -eq 0 && -x /usr/bin/python3 ]] && command -v ip >/dev/null 2>&1; then
  bridge_gateway="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}' 2>/dev/null || true)"
  if [[ "$bridge_gateway" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] && ip -4 -o addr show | awk -v gateway="$bridge_gateway" '{ split($4, address, "/"); if (address[1] == gateway) found = 1 } END { exit !found }'; then
    PORT_MANAGER_READY=1
    PORT_MANAGER_BIND_HOST="$bridge_gateway"
    port_manager_configure_args=(--configure --env-file "$INSTALL_DIR/.env" --token-file "$PORT_MANAGER_TOKEN_FILE")
    /usr/bin/python3 scripts/port-manager.py "${port_manager_configure_args[@]}"
    info "Configured the automatic port-change manager on the Docker internal interface."
  else
    warn "No local Docker gateway address was available to bind to; manual port changes remain available."
  fi
elif (( SYSTEMD )); then
  warn "/usr/bin/python3 and local Docker interfaces are required to set up the port-change manager; manual port changes remain available."
fi

if stack_running; then
  info "Madar is already running in $INSTALL_DIR; port checks were skipped because the containers are running and will be updated."
else
  check_ports=("$DASHBOARD_PORT")
  if (( PROD_TLS )); then
    check_ports+=( 4097 )
  else
    check_ports+=( "$EMBED_PORT" )
  fi
  for port in "${check_ports[@]}"; do
    if port_listening "$port"; then
      die "Port $port is already in use. Stop the process using it, then run again."
    else
      probe_status=$?
      if (( probe_status == 2 )); then
        warn "Neither ss nor lsof is available to check port $port; verify manually that it is free before continuing."
      fi
    fi
  done
fi

render_unit() {
  local source="$1" target="$2" line
  while IFS= read -r line || [[ -n "$line" ]]; do
    if (( PROD_TLS )); then
      [[ "$line" == @DEV_ONLY@* ]] && continue
      [[ "$line" == @PROD_TLS@* ]] && line="${line#@PROD_TLS@}"
    else
      [[ "$line" == @PROD_TLS@* ]] && continue
      [[ "$line" == @DEV_ONLY@* ]] && line="${line#@DEV_ONLY@}"
    fi
    line="${line//@MADAR_DIR@/$INSTALL_DIR}"
    line="${line//@MADAR_DOMAIN@/$MADAR_DOMAIN}"
    line="${line//@MADAR_EMAIL@/$MADAR_EMAIL}"
    line="${line//@MADAR_WEBROOT@/$CERTBOT_WEBROOT}"
    line="${line//@MADAR_NGINX_CONF@/$NGINX_CONF}"
    line="${line//@MADAR_NGINX_CONF_DIR@/$NGINX_CONF_DIR}"
    line="${line//@MADAR_PORT_MANAGER_TOKEN_FILE@/$PORT_MANAGER_TOKEN_FILE}"
    line="${line//@MADAR_PORT_MANAGER_BIND_HOST@/$PORT_MANAGER_BIND_HOST}"
    line="${line//@MADAR_PORT_MANAGER_TLS@/$PROD_TLS}"
    printf '%s\n' "$line"
  done < "$source" > "$target"
}

install_nginx_site() {
  local source="$1"
  rm -f -- "$NGINX_CONF"
  install -d -m 0755 "$(dirname -- "$NGINX_CONF")"
  install -m 0644 -- "$source" "$NGINX_CONF"
}

start_or_reload_nginx() {
  if systemctl is-active --quiet nginx; then
    systemctl reload nginx
  else
    systemctl enable --now nginx
  fi
}

TEMP_FILES=()
cleanup() {
  local file
  for file in "${TEMP_FILES[@]}"; do
    rm -f -- "$file" 2>/dev/null || true
  done
}
trap cleanup EXIT

if (( PROD_TLS )); then
  bootstrap_conf="$(mktemp "${TMPDIR:-/tmp}/madar-nginx-acme.XXXXXX")"
  final_conf="$(mktemp "${TMPDIR:-/tmp}/madar-nginx-final.XXXXXX")"
  TEMP_FILES+=("$bootstrap_conf" "$final_conf")

  cat > "$bootstrap_conf" <<EOF
server {
    listen 80;
    server_name $MADAR_DOMAIN;
    access_log off;

    location /.well-known/acme-challenge/ {
        root $CERTBOT_WEBROOT;
    }

    location / {
        return 404;
    }
}
EOF

  install -d -m 0755 "$CERTBOT_WEBROOT"
  install_nginx_site "$bootstrap_conf"
  nginx -t || die "Initial nginx configuration check failed."
  start_or_reload_nginx

  info "Obtaining a TLS certificate for $MADAR_DOMAIN ..."
  MADAR_DOMAIN="$MADAR_DOMAIN" MADAR_EMAIL="$MADAR_EMAIL" MADAR_WEBROOT="$CERTBOT_WEBROOT" MADAR_NGINX_CONF="$NGINX_CONF" bash deploy/certbot/obtain.sh

  compose config --quiet || die "Production Docker Compose configuration check failed."
  info "Building and starting Madar containers with the production overlay ..."
  UBUNTU_VERSION=26.04 NODE_MAJOR=24 NODE_CHANNEL=lts compose up -d --build --remove-orphans
else
  info "Building and starting Madar containers ..."
  UBUNTU_VERSION=26.04 NODE_MAJOR=24 NODE_CHANNEL=lts compose up -d --build
fi

wait_for_health() {
  local deadline=$(( SECONDS + 120 )) remaining timeout body
  while :; do
    remaining=$(( deadline - SECONDS ))
    (( remaining > 0 )) || return 1
    if (( remaining > 5 )); then timeout=5; else timeout="$remaining"; fi
    body="$(curl -fsS --max-time "$timeout" "http://127.0.0.1:$DASHBOARD_PORT/api/health" 2>/dev/null || true)"
    if [[ "$body" == *'"status":"ok"'* || "$body" == *'"status": "ok"'* ]]; then
      return 0
    fi
    (( SECONDS < deadline )) || return 1
    sleep 3
  done
}

if ! wait_for_health; then
  printf 'Could not get a healthy response from /api/health on port %s within 120 seconds.\n' "$DASHBOARD_PORT" >&2
  printf 'Check the logs: cd %q && docker compose logs --tail=100 app\n' "$INSTALL_DIR" >&2
  exit 1
fi
info "Health check passed: http://127.0.0.1:$DASHBOARD_PORT/api/health"

if (( PROD_TLS )); then
  awk -v domain="$MADAR_DOMAIN" -v lan_ip="$MADAR_LAN_IP" -v webroot="$CERTBOT_WEBROOT" -v dashboard_port="$DASHBOARD_PORT" '
  function replace_all(s, old, new,   out, idx) {
    out = ""
    while ((idx = index(s, old)) > 0) {
      out = out substr(s, 1, idx - 1) new
      s = substr(s, idx + length(old))
    }
    return out s
  }
  {
    line = $0
    line = replace_all(line, "madar.example.com", domain)
    line = replace_all(line, "/var/www/certbot", webroot)
    line = replace_all(line, "127.0.0.1:3000", "127.0.0.1:" dashboard_port)
    if (line == "    listen 4097 ssl;") line = "    listen " lan_ip ":4097 ssl;"
    print line
  }' deploy/nginx/madar.conf > "$final_conf"
  grep -q "server_name $MADAR_DOMAIN;" "$final_conf" || die "Failed to replace the domain in the nginx configuration."
  grep -q "proxy_pass http://127.0.0.1:$DASHBOARD_PORT;" "$final_conf" || die "Failed to replace the Madar dashboard upstream in the nginx configuration."
  grep -q "listen $MADAR_LAN_IP:4097 ssl;" "$final_conf" || die "Failed to replace the :4097 listen address in the nginx configuration."
  grep -q "root $CERTBOT_WEBROOT;" "$final_conf" || die "Failed to replace the ACME path in the nginx configuration."
  ! grep -q 'madar\.example\.com' "$final_conf" || die "The placeholder domain value is still present in the nginx configuration."

  install_nginx_site "$final_conf"
  if ! nginx -t; then
    install_nginx_site "$bootstrap_conf" || true
    die "Final nginx configuration check failed; the temporary ACME-only configuration was restored."
  fi
  start_or_reload_nginx
  info "Installed the final nginx configuration: https://$MADAR_DOMAIN and https://$MADAR_DOMAIN:4097"

  bash scripts/check-prod-binding.sh --dir "$INSTALL_DIR" --check-running || die "Production bind check failed."
  info "Bind guard passed: Madar ports $DASHBOARD_PORT and 4097 are bound to 127.0.0.1."
fi

if (( SYSTEMD )); then
  unit_tmp="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/madar.service.XXXXXX")"
  TEMP_FILES+=("$unit_tmp")
  render_unit "$UNIT_TEMPLATE" "$unit_tmp"
  port_manager_unit_tmp=''
  if (( PORT_MANAGER_READY )); then
    port_manager_unit_tmp="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/madar-port-manager.service.XXXXXX")"
    TEMP_FILES+=("$port_manager_unit_tmp")
    render_unit "$PORT_MANAGER_UNIT_TEMPLATE" "$port_manager_unit_tmp"
  fi

  if (( PROD_TLS )); then
    renew_service_tmp="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/certbot-renew.service.XXXXXX")"
    renew_timer_tmp="$(mktemp "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/certbot-renew.timer.XXXXXX")"
    TEMP_FILES+=("$renew_service_tmp" "$renew_timer_tmp")
    render_unit "$RENEW_SERVICE_TEMPLATE" "$renew_service_tmp"
    render_unit "$RENEW_TIMER_TEMPLATE" "$renew_timer_tmp"
  fi

  if [[ "$(id -u)" -eq 0 ]]; then
    install -m 0644 "$unit_tmp" "$SYSTEMD_UNIT"
    if (( PORT_MANAGER_READY )); then
      install -m 0644 "$port_manager_unit_tmp" "$PORT_MANAGER_SYSTEMD_UNIT"
    fi
    if (( PROD_TLS )); then
      install -m 0644 "$renew_service_tmp" "$CERTBOT_SERVICE_UNIT"
      install -m 0644 "$renew_timer_tmp" "$CERTBOT_TIMER_UNIT"
    fi
    systemctl daemon-reload
    if (( PORT_MANAGER_READY )); then
      if systemctl enable madar-port-manager.service && systemctl restart madar-port-manager.service; then
        info "Enabled the Madar port-change manager."
      else
        warn "Could not start the port-change manager; the main service remains without automatic port changes."
      fi
    fi
    systemctl enable --now madar.service
    if (( PROD_TLS )); then
      systemctl enable --now certbot-renew.timer
      info "Installed and enabled systemd units: madar.service and certbot-renew.timer"
    else
      info "Installed and enabled systemd unit: madar.service"
    fi
  else
    warn "The unit runs as root; verified that $INSTALL_DIR and every parent path are owned by root and not writable by group/others. Do not add env files or secrets to the unit."
    info "To enable automatic startup on boot, run the following command:"
    printf 'sudo install -m 0644 %q %q && sudo systemctl daemon-reload && sudo systemctl enable --now madar.service\n' "$unit_tmp" "$SYSTEMD_UNIT"
    warn "The file $unit_tmp contains only the install path, with no secrets or EnvironmentFile."
    trap - EXIT
  fi
else
  info "Skipped systemd installation as requested (--no-systemd)."
fi

info ""
info "Madar was installed successfully in: $INSTALL_DIR"
if (( PROD_TLS )); then
  info "Dashboard: https://$MADAR_DOMAIN"
  info "VS Code and OpenCode: https://$MADAR_DOMAIN:4097 — via the authenticated proxy, with editor+ access gate"
  info "Make sure the firewall allows only 80, 443, and $MADAR_LAN_IP:4097, and does not allow direct access to 127.0.0.1:$DASHBOARD_PORT."
else
  info "Dashboard: http://localhost:$DASHBOARD_PORT — create the first account on first visit."
  info "VS Code and OpenCode open from inside the dashboard through the authenticated proxy on port $EMBED_PORT."
  info "Security note: ports $DASHBOARD_PORT and $EMBED_PORT are published on 127.0.0.1 by default. If you set WSD_EMBEDDED_PUBLISH_HOST=0.0.0.0, use --prod-tls or terminate TLS in front of both before sharing the address with the team."
fi
