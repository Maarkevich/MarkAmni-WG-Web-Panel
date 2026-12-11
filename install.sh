#!/usr/bin/env bash
# ============================================================
#  MarkAmni WG Web Panel — установщик (AWG 2.0 / 3.1 + Сканер портов)
#  Поддерживаемые ОС: Ubuntu 22.04 / 24.04 (amd64)
#  Запуск: bash <(curl -fsSL https://raw.githubusercontent.com/Maarkevich/MarkAmni-WG-Web-Panel/main/install.sh)
#  Неинтерактивный запуск:
#    NONINTERACTIVE=1 PANEL_PORT=3080 AWG_PORT=51820 AWG_VERSION=3.1 bash install.sh
# ============================================================
set -euo pipefail

# ── Цвета ────────────────────────────────────────────────────
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
CYAN='\033[0;36m'; BOLD='\033[1m'; RESET='\033[0m'

info()    { echo -e "${CYAN}[•]${RESET} $*"; }
success() { echo -e "${GREEN}[✓]${RESET} $*"; }
warn()    { echo -e "${YELLOW}[!]${RESET} $*"; }
error()   { echo -e "${RED}[✗]${RESET} $*"; exit 1; }
step()    { echo -e "\n${BOLD}${CYAN}━━━ $* ━━━${RESET}"; }

# ── Проверка root ─────────────────────────────────────────────
[[ $EUID -ne 0 ]] && error "Запустите скрипт от root: sudo bash install.sh"

# ── Функции проверки портов ───────────────────────────────────
is_port_busy() {
    local proto="$1"
    local port="$2"
    if [[ "$proto" == "tcp" ]]; then
        ss -tlnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\])${port}$"
    else
        ss -ulnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\])${port}$"
    fi
}

find_free_port() {
    local proto="$1"
    shift
    for p in "$@"; do
        if ! is_port_busy "$proto" "$p"; then
            echo "$p"
            return 0
        fi
    done
    for _ in $(seq 1 30); do
        local p=$((RANDOM % 20000 + 20000))
        if ! is_port_busy "$proto" "$p"; then
            echo "$p"
            return 0
        fi
    done
    echo "$1"
}

show_busy_ports() {
    echo -e "${BOLD}  Занятые внешние порты на этом сервере:${RESET}"
    local busy_out
    busy_out=$(ss -tulnpH 2>/dev/null | grep -v '127\.0\.0\.' | awk '{
        proto=$1; addr=$5; proc=$7;
        n=split(addr, a, ":"); port=a[n];
        gsub(/users:\(\("|",pid=.*/, "", proc);
        printf "    %-4s %-6s %s\n", toupper(proto), port, (proc != "" ? proc : "system")
    }' | sort -k2 -n -u)
    if [[ -n "$busy_out" ]]; then
        echo "$busy_out"
    else
        echo "    (внешних занятых портов не обнаружено)"
    fi
    echo ""
}

# ── Константы и автоопределение ───────────────────────────────
PANEL_DIR="/opt/MarkAmni-WG-Web-Panel"
AWG_IFACE="${AWG_IFACE:-awg0}"
AWG_CONF="/etc/amnezia/amneziawg/${AWG_IFACE}.conf"
SERVICE_NAME="markamni-panel"
REPO_URL="https://github.com/Maarkevich/MarkAmni-WG-Web-Panel.git"

SERVER_IP=$(curl -s4 --connect-timeout 5 https://api.ipify.org || hostname -I | awk '{print $1}')
WAN_IFACE=$(ip route get 8.8.8.8 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="dev") print $(i+1)}' | head -1)
WAN_IFACE="${WAN_IFACE:-eth0}"

DEFAULT_PANEL_PORT=$(find_free_port tcp 3080 8880 9443 8080 8443 2053 2083 3090)
DEFAULT_AWG_PORT=$(find_free_port udp 51820 4500 500 4433 51821 55120 3478 8854)

PANEL_PORT="${PANEL_PORT:-$DEFAULT_PANEL_PORT}"
AWG_PORT="${AWG_PORT:-$DEFAULT_AWG_PORT}"
AWG_VERSION="${AWG_VERSION:-3.1}"
AWG_SUBNET="${AWG_SUBNET:-10.8.1.0/24}"
AWG_SERVER_IP="${AWG_SERVER_IP:-10.8.1.1/24}"

# ── Баннер ────────────────────────────────────────────────────
clear 2>/dev/null || true
echo -e "${BOLD}${CYAN}"
echo "  ███╗   ███╗ █████╗ ██████╗ ██╗  ██╗ █████╗ ███╗   ███╗███╗   ██╗██╗"
echo "  ████╗ ████║██╔══██╗██╔══██╗██║ ██╔╝██╔══██╗████╗ ████║████╗  ██║██║"
echo "  ██╔████╔██║███████║██████╔╝█████╔╝ ███████║██╔████╔██║██╔██╗ ██║██║"
echo "  ██║╚██╔╝██║██╔══██║██╔══██╗██╔═██╗ ██╔══██║██║╚██╔╝██║██║╚██╗██║██║"
echo "  ██║ ╚═╝ ██║██║  ██║██║  ██║██║  ██╗██║  ██║██║ ╚═╝ ██║██║ ╚████║██║"
echo "  ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝     ╚═╝╚═╝  ╚═══╝╚═╝"
echo -e "${RESET}"
echo -e "  ${BOLD}MarkAmni WG Web Panel — установщик (AWG 2.0 / 3.1 + QUIC SNI)${RESET}"
echo -e "  Сервер: ${YELLOW}${SERVER_IP}${RESET}  |  WAN: ${YELLOW}${WAN_IFACE}${RESET}"
echo ""

# ── Сканер портов и интерактивный выбор портов ────────────────
show_busy_ports

if [[ -z "${NONINTERACTIVE:-}" && -t 0 ]]; then
    echo -e "${BOLD}${CYAN}  Настройка портов и протокола (Enter — оставить рекомендуемое):${RESET}"

    while true; do
        read -rp "  Порт веб-панели (TCP) [${PANEL_PORT}]: " INPUT_PANEL_PORT
        INPUT_PANEL_PORT="${INPUT_PANEL_PORT:-$PANEL_PORT}"
        if ! [[ "$INPUT_PANEL_PORT" =~ ^[0-9]+$ ]] || (( INPUT_PANEL_PORT < 1 || INPUT_PANEL_PORT > 65535 )); then
            warn "Некорректный порт: $INPUT_PANEL_PORT"
            continue
        fi
        if is_port_busy tcp "$INPUT_PANEL_PORT"; then
            warn "TCP порт ${INPUT_PANEL_PORT} уже занят другим процессом! Выберите другой."
            continue
        fi
        PANEL_PORT="$INPUT_PANEL_PORT"
        break
    done

    while true; do
        read -rp "  Порт AmneziaWG (UDP) [${AWG_PORT}]: " INPUT_AWG_PORT
        INPUT_AWG_PORT="${INPUT_AWG_PORT:-$AWG_PORT}"
        if ! [[ "$INPUT_AWG_PORT" =~ ^[0-9]+$ ]] || (( INPUT_AWG_PORT < 1 || INPUT_AWG_PORT > 65535 )); then
            warn "Некорректный порт: $INPUT_AWG_PORT"
            continue
        fi
        if is_port_busy udp "$INPUT_AWG_PORT"; then
            warn "UDP порт ${INPUT_AWG_PORT} уже занят другим процессом! Выберите другой."
            continue
        fi
        AWG_PORT="$INPUT_AWG_PORT"
        break
    done

    read -rp "  Версия протокола AmneziaWG (2.0 / 3.0 / 3.1) [${AWG_VERSION}]: " INPUT_AWG_VER
    INPUT_AWG_VER="${INPUT_AWG_VER:-$AWG_VERSION}"
    if [[ "$INPUT_AWG_VER" == "1.5" || "$INPUT_AWG_VER" == "2.0" || "$INPUT_AWG_VER" == "3.0" || "$INPUT_AWG_VER" == "3.1" ]]; then
        AWG_VERSION="$INPUT_AWG_VER"
    fi

    read -rp "  Подсеть VPN [${AWG_SUBNET}]: " INPUT_SUBNET
    if [[ -n "${INPUT_SUBNET:-}" ]]; then
        AWG_SUBNET="$INPUT_SUBNET"
        AWG_SERVER_IP="$(echo "$AWG_SUBNET" | sed -E 's/\.[0-9]+\//.1\//')"
    fi
    echo ""
else
    if is_port_busy tcp "$PANEL_PORT"; then
        warn "TCP порт ${PANEL_PORT} занят! Автовыбор свободного порта: ${DEFAULT_PANEL_PORT}"
        PANEL_PORT="$DEFAULT_PANEL_PORT"
    fi
    if is_port_busy udp "$AWG_PORT"; then
        warn "UDP порт ${AWG_PORT} занят! Автовыбор свободного порта: ${DEFAULT_AWG_PORT}"
        AWG_PORT="$DEFAULT_AWG_PORT"
    fi
fi

echo -e "  Панель: ${GREEN}${PANEL_PORT}/TCP${RESET}  |  AWG ${GREEN}${AWG_VERSION}${RESET}: ${GREEN}${AWG_PORT}/UDP${RESET}  |  Подсеть: ${GREEN}${AWG_SUBNET}${RESET}"
echo ""

# ── 1. Системные зависимости ──────────────────────────────────
step "1/7 Установка системных зависимостей"

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
    curl wget git unzip ca-certificates gnupg software-properties-common \
    iptables iptables-persistent netfilter-persistent \
    iproute2 procps lsb-release \
    2>&1 | grep -E "^\(Reading|Unpacking|Setting up" || true

success "Системные пакеты установлены"

# ── 2. AmneziaWG ──────────────────────────────────────────────
step "2/7 Установка AmneziaWG"

if ! command -v awg &>/dev/null; then
    apt-get install -y -qq "linux-headers-$(uname -r)" 2>/dev/null || true
    add-apt-repository -y ppa:amnezia/ppa >/dev/null 2>&1
    apt-get update -qq
    apt-get install -y -qq amneziawg amneziawg-tools
    success "AmneziaWG $(awg --version 2>/dev/null | head -1) установлен"
else
    success "AmneziaWG уже установлен: $(awg --version 2>/dev/null | head -1)"
fi

echo "net.ipv4.ip_forward=1" > /etc/sysctl.d/99-awg.conf
echo "net.ipv6.conf.all.forwarding=1" >> /etc/sysctl.d/99-awg.conf
sysctl -p /etc/sysctl.d/99-awg.conf -q

# ── 3. Node.js 20 ─────────────────────────────────────────────
step "3/7 Установка Node.js 20"

if ! node --version 2>/dev/null | grep -qE "v(20|22|24)"; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null 2>&1
    apt-get install -y -qq nodejs
fi
success "Node.js $(node --version) установлен"

# ── 4. Bun ────────────────────────────────────────────────────
step "4/7 Установка Bun"

export BUN_INSTALL="/root/.bun"
export PATH="$BUN_INSTALL/bin:$PATH"

if ! command -v bun &>/dev/null; then
    curl -fsSL https://bun.sh/install | bash -s -- --no-interactive
fi
success "Bun $(bun --version) установлен"

# ── 5. Клонирование и сборка панели ───────────────────────────
step "5/7 Установка панели MarkAmni WG Web Panel"

if [[ -d "$PANEL_DIR/.git" ]]; then
    info "Обновление существующей установки..."
    cd "$PANEL_DIR"
    git pull -q origin main
else
    info "Клонирование репозитория..."
    rm -rf "$PANEL_DIR"
    git clone -q "$REPO_URL" "$PANEL_DIR"
    cd "$PANEL_DIR"
fi

mkdir -p "$PANEL_DIR/data/panel"
NEXTAUTH_SECRET=$(openssl rand -hex 32)

cat > "$PANEL_DIR/.env" << ENV
NODE_ENV=production
PORT=${PANEL_PORT}
HOSTNAME=0.0.0.0
NEXTAUTH_URL=http://${SERVER_IP}:${PANEL_PORT}
NEXTAUTH_SECRET=${NEXTAUTH_SECRET}
SERVER_IP=${SERVER_IP}
AWG_IFACE=${AWG_IFACE}
AWG_PORT=${AWG_PORT}
VPN_PORT=${AWG_PORT}
AWG_SUBNET=${AWG_SUBNET}
AWG_SERVER_IP=${AWG_SERVER_IP}
WAN_IFACE=${WAN_IFACE}
PANEL_DATA_DIR=${PANEL_DIR}/data/panel
ENV

info "Установка зависимостей..."
bun install --frozen-lockfile >/dev/null 2>&1 || bun install >/dev/null 2>&1

info "Сборка Next.js..."
bun run build

rm -rf node_modules
success "Панель собрана"

# ── 6. AmneziaWG (2.0 / 3.0 / 3.1) конфиг и запуск ────────────
step "6/7 Настройка AmneziaWG ${AWG_VERSION}"

mkdir -p "$(dirname "$AWG_CONF")"

write_awg_conf() {
    local VER="$1"
    local EXTRA_31=""
    if [[ "$VER" == "3.0" || "$VER" == "3.1" ]]; then
        EXTRA_31="ContentPaddingAddition = 27-97
RekeyAfterTime = 116-131
RekeyTimeout = 6-9
RejectAfterTime = 171-196
KeepaliveTimeout = 9-16
MaxHandshakeAttempts = 18-26"
    fi
    if [[ "$VER" == "3.1" ]]; then
        EXTRA_31="HeaderProtectionKey = ${HPK}
${EXTRA_31}
RandomTrailers = on
DisableCookies = on"
    fi

    cat > "$AWG_CONF" << AWG
# Сгенерировано MarkAmni WG Web Panel (AWG ${VER})
[Interface]
Address = ${AWG_SERVER_IP}
ListenPort = ${AWG_PORT}
PrivateKey = ${SERVER_PRIV}
MTU = 1280

# Параметры маскировки AmneziaWG ${VER} (DPI-resistant)
Jc = ${JC}
Jmin = ${JMIN}
Jmax = ${JMAX}
S1 = ${S1}
S2 = ${S2}
S3 = ${S3}
S4 = ${S4}
H1 = ${H1S}-$((H1S + H1D))
H2 = ${H2S}-$((H2S + H2D))
H3 = ${H3S}-$((H3S + H3D))
H4 = ${H4S}-$((H4S + H4D))
I1 = ${I1_QUIC}
${EXTRA_31}

PostUp = iptables -A FORWARD -i %i -j ACCEPT; iptables -A FORWARD -o %i -j ACCEPT; iptables -t nat -A POSTROUTING -o ${WAN_IFACE} -j MASQUERADE
PostDown = iptables -D FORWARD -i %i -j ACCEPT; iptables -D FORWARD -o %i -j ACCEPT; iptables -t nat -D POSTROUTING -o ${WAN_IFACE} -j MASQUERADE
AWG
    chmod 600 "$AWG_CONF"
}

if [[ ! -f "$AWG_CONF" ]]; then
    info "Генерация серверных ключей AWG ${AWG_VERSION}..."
    SERVER_PRIV=$(awg genkey)
    SERVER_PUB=$(echo "$SERVER_PRIV" | awg pubkey)
    HPK=$(openssl rand -base64 32)

    JC=$((RANDOM % 4 + 4))
    JMIN=$((RANDOM % 20 + 10))
    JMAX=$((JMIN + RANDOM % 40 + 40))
    S1=$((RANDOM % 50 + 16))
    S2=$((RANDOM % 50 + 16))
    while (( S1 + 56 == S2 || S1 == S2 )); do S2=$((RANDOM % 50 + 16)); done
    S3=$((RANDOM % 40 + 15))
    S4=$((RANDOM % 40 + 15))
    while (( S3 == S4 )); do S4=$((RANDOM % 40 + 15)); done

    H1S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 100000000 ))
    H2S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 400000000 ))
    H3S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 700000000 ))
    H4S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 1000000000 ))
    H1D=$((RANDOM % 150000 + 50000))
    H2D=$((RANDOM % 150000 + 50000))
    H3D=$((RANDOM % 150000 + 50000))
    H4D=$((RANDOM % 150000 + 50000))

    # Проверенный RFC 9000 QUIC v1 Initial пакет (из warp-generation-config)
    I1_QUIC="<b 0xc5000000010826d86f66ad7ce163000044d0281711d7710685a10bafa4d241fe2c9bf06b04d70fe08bf8179abba90d0b6a9669fe8afae5600934c2da89bcbd3c5546914323abe59e17963d18214487c24351a70f9e249d46481879825301cd0e271277d7461827f2237b6ddfda7becd1402ab7520c61bf00089f5539dea5080f287906faa23ca79ed139baa90ca7362038477e9947194c2e7285e649bd4072f5caad7a09e18ccac98a8e5d128ceb389274ec4ec83ad2df56c7bcf6f31ac46915a7d793983af1a09e7c14857efcd67f66b7c6c7caec9bfb94ce69eda984acf7d03418ffde28dfc83564b0fbd9c87da81a7c3a7d92aefb99ce6b839fb034c68f35b5c9a1c65d14e1db5d8431224f4fc46f2ff65805c69d4e6fd63b7980a938f6338ab4f5716b17730e718128fd03023cbe67e8a2333a65b9136a1a546070f62e202cd65b000fa46d8c78161fc13d231c336116bc13bcc6af8b1bce505cb47541b0b4e92ba9bc6fc1e33be808d39c97d21722cb6d13a24ab2438c6527495bded7173337a96db10e7c7cb0dff3855dba80665ff5a8f371d4d4dcb8bfbc5d51c9c882b21381c0c18b95e5372138a4c21d52255528ce197fbeb16e2d582a47cc9e19bdb50ac8df0c8984a0b302bb6e3076c26532d264a73bd3fb169d16b0ce290ed1ccb0b7b8f9030e6631ddeb5f26c69a115c89535bdacb2ce8b452d1ced9f9a89c36592bfabf4d7d037f7ed1acc846e42a7649d2abe188b10a8f3bd5b85b22b0509cb4f5ce0d43895ce52b4ca13828210ef6cf71f6cd3b6372a54ee2a49c7eee576b79f9dec4547fe91fc156d57ab0ccbfd727ebe0a825e22ce4c1a002b148481e9654db6cd53b1c24a690772e23dcf5a4c5a4fb955adfc0532d7ca36ab577929db56865b1ecb89667f5289ff0a9824d4c28045b95c06edae09429d80d2d2badc30a19acbe7e82a56ba99fb3e3238ee1e72a2445910be5d28b59337194b29256288c3ad2808f435dd46bebd9b0ccd1e7c4d0f8df811c80baa0d2f6b351e793308498bc30e5dbcab406e23776e22d97ce4ab5e963d0676e376baa13ae43d25c0d3bea1b4798afabadd78709768b9de5deba8217d744f5958d44cacf42d7ea3733375df16cded5701c6c8e8db8416c440aa1cb5db684a1a4f39e24038b90ddd35b1e5fa2c10a79180023c81b4e6bdcce0ed63357005e180b1312e5d4b33d292ca2e9bdbbae747ba15b4fc17e79d01b0c9329d201d5a64f7967832b67a8c673ca8f125c12be31d4fc22104f3e0621fa50ccc228d6bb688c3d2deb56ce547a700100b010d84d90878dc51fe67247e732ec6db944c6cec4b1608d71b0f8d471772bde6a153768fe53c9d2bf5a33630e8bdddffe8ae90ce852fb5263bd6a61df140b0fe114cca39a292e82ef0a7e4f4638b999e465e22c875bbd0310e275bb70e4f66d8da235d93011208d7dec3ead4e826d53518b53b600d30fc40ba74ebff0f6e5b99756f594827b4c18fa54d7840156b485d1c4246a78fea594fad626fb6fb7a40ecb6e3a4957a051a43bdd34ffb576dea0c55b7227df74bdd71ad9f2e28b24bee3aaafe8123f1794e7b9d67093fc1bea931f54453d9e8ceec8d568052d99a1cb2ab051ff496eaa4122156a8dd261a9da2db64c0e9555ac657794c9ff46e6c3eb7ea57dfd762033fc094e2449baf2ae5772829d0cadd95565c74015ced5bc1d559c99ec28e2799e47f0a53589cc936ce094f5e18fccd7c97ad8cff05346cf5588cbb7afa1e3>"

    write_awg_conf "$AWG_VERSION"
    success "Конфиг AWG ${AWG_VERSION} создан (PublicKey: ${SERVER_PUB})"
else
    success "Конфиг AWG уже существует, пропускаем"
fi

# Поднять интерфейс (с авто-откатом на AWG 2.0, если установленный модуль ядра не поддерживает 3.1)
awg-quick down "$AWG_IFACE" 2>/dev/null || true
if ! awg-quick up "$AWG_IFACE"; then
    if [[ "$AWG_VERSION" != "2.0" ]]; then
        warn "Установленный модуль amneziawg не поддерживает параметры AWG ${AWG_VERSION}. Переключаюсь на AWG 2.0..."
        AWG_VERSION="2.0"
        write_awg_conf "2.0"
        awg-quick down "$AWG_IFACE" 2>/dev/null || true
        awg-quick up "$AWG_IFACE"
    else
        error "Не удалось поднять интерфейс ${AWG_IFACE}"
    fi
fi
systemctl enable "awg-quick@${AWG_IFACE}" -q
success "Интерфейс ${AWG_IFACE} активен (AWG ${AWG_VERSION})"

if command -v ufw &>/dev/null && ufw status 2>/dev/null | grep -qi "Status: active"; then
    ufw allow "${PANEL_PORT}/tcp" comment "MarkAmni Panel" >/dev/null 2>&1 || true
    ufw allow "${AWG_PORT}/udp" comment "AmneziaWG VPN" >/dev/null 2>&1 || true
    success "Порты ${PANEL_PORT}/TCP и ${AWG_PORT}/UDP открыты в UFW"
fi

# ── 7. Systemd-сервис панели ──────────────────────────────────
step "7/7 Запуск панели через systemd"

cat > "/etc/systemd/system/${SERVICE_NAME}.service" << SVC
[Unit]
Description=MarkAmni WG Web Panel
After=network.target awg-quick@${AWG_IFACE}.service

[Service]
Type=simple
WorkingDirectory=${PANEL_DIR}
EnvironmentFile=${PANEL_DIR}/.env
Environment=PATH=/root/.bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/root/.bun/bin/bun .next/standalone/server.js
Restart=always
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
SVC

systemctl daemon-reload
systemctl enable "$SERVICE_NAME" -q
systemctl restart "$SERVICE_NAME"

info "Ожидание запуска панели..."
for _ in $(seq 1 20); do
    if curl -sf "http://127.0.0.1:${PANEL_PORT}/api/health" &>/dev/null; then
        break
    fi
    sleep 1
done

CREDS_FILE="$PANEL_DIR/data/panel/initial-credentials.txt"
PANEL_PASS=""
for _ in $(seq 1 10); do
    if [[ -f "$CREDS_FILE" ]]; then
        PANEL_PASS=$(grep -i "пароль\|Password" "$CREDS_FILE" | awk '{print $NF}' | head -1)
        [[ -n "$PANEL_PASS" ]] && break
    fi
    sleep 1
done

iptables-save > /etc/iptables/rules.v4 2>/dev/null || true

# ── Опционально: Nginx + SSL ──────────────────────────────────
setup_nginx_ssl() {
    local DOMAIN="$1"
    local EMAIL="$2"

    if is_port_busy tcp 80 || is_port_busy tcp 443; then
        warn "Порты 80 или 443 уже заняты! Автонастройка Nginx/SSL пропущена, чтобы не сломать существующие сервисы."
        return 0
    fi

    info "Установка Nginx и Certbot..."
    apt-get install -y -qq nginx certbot python3-certbot-nginx

    cat > "/etc/nginx/sites-available/markamni-panel" << NGINXEOF
server {
    listen 80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://\$host\$request_uri; }
}
NGINXEOF
    ln -sf /etc/nginx/sites-available/markamni-panel /etc/nginx/sites-enabled/markamni-panel
    rm -f /etc/nginx/sites-enabled/default
    systemctl enable nginx -q && systemctl restart nginx

    info "Получение SSL-сертификата Let's Encrypt..."
    certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --email "$EMAIL" --redirect

    cat > "/etc/nginx/sites-available/markamni-panel" << NGINXEOF
server {
    listen 80;
    server_name ${DOMAIN};
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://\$host\$request_uri; }
}
server {
    listen 443 ssl;
    server_name ${DOMAIN};
    ssl_certificate     /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;
    include             /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam         /etc/letsencrypt/ssl-dhparams.pem;
    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header X-Content-Type-Options nosniff always;
    client_max_body_size 64m;
    location / {
        proxy_pass         http://127.0.0.1:${PANEL_PORT};
        proxy_http_version 1.1;
        proxy_set_header   Upgrade \$http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host \$host;
        proxy_set_header   X-Real-IP \$remote_addr;
        proxy_set_header   X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto \$scheme;
        proxy_read_timeout 300s;
        proxy_cache_bypass \$http_upgrade;
    }
}
NGINXEOF
    nginx -t && systemctl reload nginx
    success "HTTPS настроен: https://${DOMAIN}"
}

if [[ -n "${DOMAIN:-}" && -n "${SSL_EMAIL:-}" ]]; then
    setup_nginx_ssl "$DOMAIN" "$SSL_EMAIL"
    PANEL_URL="https://${DOMAIN}"
else
    PANEL_URL="http://${SERVER_IP}:${PANEL_PORT}"
fi

# ── Итоговый вывод ────────────────────────────────────────────
echo ""
echo -e "${BOLD}${GREEN}┌─────────────────────────────────────────────────┐${RESET}"
echo -e "${BOLD}${GREEN}│        MarkAmni WG Web Panel установлена!       │${RESET}"
echo -e "${BOLD}${GREEN}└─────────────────────────────────────────────────┘${RESET}"
echo ""
echo -e "  ${BOLD}🌐 Адрес панели:${RESET}  ${CYAN}${PANEL_URL}${RESET}"
echo ""
echo -e "  ${BOLD}🔑 Учётные данные:${RESET}"
echo -e "     Логин:  ${YELLOW}admin${RESET}"
echo -e "     Пароль: ${YELLOW}${PANEL_PASS:-см. файл ${CREDS_FILE}}${RESET}"
echo ""
echo -e "  ${BOLD}🛡️  AmneziaWG ${AWG_VERSION}:${RESET}"
echo -e "     Интерфейс: ${GREEN}${AWG_IFACE} (активен)${RESET}"
echo -e "     Порт:      ${YELLOW}${AWG_PORT}/UDP${RESET}"
echo -e "     Подсеть:   ${YELLOW}${AWG_SUBNET}${RESET}"
echo ""
echo -e "  Файл с паролем: ${CYAN}${CREDS_FILE}${RESET}"
echo ""
echo -e "${BOLD}${GREEN}─────────────────────────────────────────────────────${RESET}"
echo ""
