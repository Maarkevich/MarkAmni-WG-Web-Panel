#!/usr/bin/env bash
# ============================================================
#  MarkAmni WG Web Panel — установщик (AWG 2.0 / 3.1 + Сканер портов)
#  Поддерживаемые ОС: Ubuntu 22.04 / 24.04 (amd64)
#  Запуск (автоустановка на 3080/TCP и 4500/UDP, если они свободны):
#    bash <(curl -fsSL https://raw.githubusercontent.com/Maarkevich/MarkAmni-WG-Web-Panel/main/install.sh)
#  Принудительный ручной выбор портов / параметров:
#    ASK_PORTS=1 bash <(curl -fsSL https://raw.githubusercontent.com/Maarkevich/MarkAmni-WG-Web-Panel/main/install.sh)
#  Свои порты / версия без вопросов:
#    NONINTERACTIVE=1 PANEL_PORT=3080 AWG_PORT=4500 AWG_VERSION=3.1 bash install.sh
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

# ── Сканер и умный подбор портов ──────────────────────────────
PANEL_CANDIDATES=(
    "3080|Основной рекомендованный порт веб-панели"
    "8880|HTTP-alt (совместим с проксированием Cloudflare)"
    "8443|HTTPS-alt (совместим с Cloudflare SSL)"
    "2053|Альтернативный веб-порт (Cloudflare)"
    "2083|Альтернативный защищённый порт (Cloudflare)"
    "8080|Стандартный альтернативный HTTP-порт"
    "9443|Высокий TCP-порт управления панелью"
    "3090|Резервный порт веб-панели"
)

AWG_CANDIDATES=(
    "4500|IPSec NAT-T / VoWiFi — лучший обход ТСПУ, Wi-Fi и LTE в РФ, низкий пинг"
    "55424|Официальный порт приложения AmneziaVPN 5.1 по умолчанию"
    "500|IPSec IKE — системный VPN-порт, не режется мобильными сетями"
    "3478|STUN / WebRTC — звонки и онлайн-игры, минимальный джиттер"
    "4433|Альтернативный порт QUIC / HTTP3"
    "2408|Порт туннелей Cloudflare WARP"
    "55120|Высокий нестандартный UDP-порт"
    "51820|Стандартный WireGuard (резервный, может ограничиваться на LTE)"
)

is_port_busy() {
    local proto="$1"
    local port="$2"
    if [[ "$proto" == "tcp" ]]; then
        ss -tlnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\])${port}$"
    else
        ss -ulnH 2>/dev/null | awk '{print $4}' | grep -Eq "(:|\])${port}$"
    fi
}

port_owner() {
    local proto="$1"
    local port="$2"
    local flag="-ulnpH"
    [[ "$proto" == "tcp" ]] && flag="-tlnpH"
    local proc
    proc=$(ss $flag 2>/dev/null | awk -v p="$port" '$4 ~ "(:|\\])"p"$" {print $6; exit}')
    proc=$(echo "$proc" | sed -E 's/.*users:\(\("([^"]+)".*/\1/')
    [[ -z "$proc" ]] && proc="system/kernel"
    echo "$proc"
}

find_best_free_port() {
    local proto="$1"
    shift
    local entry p
    for entry in "$@"; do
        p="${entry%%|*}"
        if ! is_port_busy "$proto" "$p"; then
            echo "$p"
            return 0
        fi
    done
    for _ in $(seq 1 30); do
        p=$((RANDOM % 20000 + 20000))
        if ! is_port_busy "$proto" "$p"; then
            echo "$p"
            return 0
        fi
    done
    echo "35424"
}

print_available_candidates() {
    local proto="$1"
    local recommended="$2"
    shift 2
    local entry p desc proto_up
    proto_up=$(echo "$proto" | tr '[:lower:]' '[:upper:]')
    for entry in "$@"; do
        p="${entry%%|*}"
        desc="${entry#*|}"
        if ! is_port_busy "$proto" "$p"; then
            if [[ "$p" == "$recommended" ]]; then
                echo -e "    ${GREEN}★ ${BOLD}${p}/${proto_up}${RESET} — ${desc} ${GREEN}${BOLD}(РЕКОМЕНДУЕТСЯ)${RESET}"
            else
                echo -e "    ${CYAN}• ${p}/${proto_up}${RESET} — ${desc}"
            fi
        fi
    done
}

show_busy_ports() {
    echo -e "${BOLD}  Сканирование занятых внешних портов сервера:${RESET}"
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

can_prompt_tty() {
    [[ -z "${NONINTERACTIVE:-}" ]] && [[ -t 0 || -t 1 ]] && [[ -r /dev/tty ]]
}

prompt_port_choice() {
    local proto="$1"
    local label="$2"
    local recommended="$3"
    local __resultvar="$4"
    shift 4
    local proto_up input_port owner
    proto_up=$(echo "$proto" | tr '[:lower:]' '[:upper:]')

    echo -e "  ${BOLD}Доступные свободные ${proto_up}-порты для ${label}:${RESET}"
    print_available_candidates "$proto" "$recommended" "$@"
    echo ""

    while true; do
        read -rp "  Выберите ${proto_up}-порт для ${label} (Enter = рекомендуемый ${recommended}): " input_port </dev/tty || input_port=""
        input_port="${input_port:-$recommended}"
        if ! [[ "$input_port" =~ ^[0-9]+$ ]] || (( input_port < 1 || input_port > 65535 )); then
            warn "Некорректный номер порта: ${input_port} (допустимо 1..65535)"
            continue
        fi
        if is_port_busy "$proto" "$input_port"; then
            owner=$(port_owner "$proto" "$input_port")
            warn "${proto_up}-порт ${input_port} уже занят (${owner})! Выберите свободный порт из списка выше."
            continue
        fi
        printf -v "$__resultvar" '%s' "$input_port"
        break
    done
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

EXISTING_PANEL_PORT=""
EXISTING_AWG_PORT=""
if [[ -f "$PANEL_DIR/.env" ]]; then
    EXISTING_PANEL_PORT=$(grep -E '^PORT=' "$PANEL_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '[:space:]' || true)
    EXISTING_AWG_PORT=$(grep -E '^AWG_PORT=' "$PANEL_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '[:space:]' || true)
fi

PRIMARY_PANEL_PORT="${PANEL_PORT:-${EXISTING_PANEL_PORT:-3080}}"
PRIMARY_AWG_PORT="${AWG_PORT:-${EXISTING_AWG_PORT:-4500}}"
BEST_FREE_PANEL_PORT=$(find_best_free_port tcp "${PANEL_CANDIDATES[@]}")
BEST_FREE_AWG_PORT=$(find_best_free_port udp "${AWG_CANDIDATES[@]}")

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
echo -e "  ${BOLD}MarkAmni WG Web Panel v0.3 — лёгкий установщик (AWG 2.0 / 3.1 + RU SNI)${RESET}"
echo -e "  Сервер: ${YELLOW}${SERVER_IP}${RESET}  |  WAN: ${YELLOW}${WAN_IFACE}${RESET}"
echo ""

# ── Сканер портов: автоустановка если рекомендованные свободны ─
show_busy_ports

PANEL_BUSY=0
AWG_BUSY=0
if is_port_busy tcp "$PRIMARY_PANEL_PORT"; then
    # Если это обновление самой панели и порт держит наш же сервис — конфликта нет
    if ! { [[ "$PRIMARY_PANEL_PORT" == "$EXISTING_PANEL_PORT" ]] && systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; }; then
        PANEL_BUSY=1
    fi
fi
if is_port_busy udp "$PRIMARY_AWG_PORT"; then
    # Если это обновление и UDP-порт держит наш же интерфейс awg0 — конфликта нет
    if ! { [[ "$PRIMARY_AWG_PORT" == "$EXISTING_AWG_PORT" ]] && ip link show "$AWG_IFACE" &>/dev/null; }; then
        AWG_BUSY=1
    fi
fi

if [[ "${ASK_PORTS:-0}" != "1" && "$PANEL_BUSY" -eq 0 && "$AWG_BUSY" -eq 0 ]]; then
    PANEL_PORT="$PRIMARY_PANEL_PORT"
    AWG_PORT="$PRIMARY_AWG_PORT"
    success "Рекомендованные порты свободны (${PANEL_PORT}/TCP и ${AWG_PORT}/UDP) — устанавливаю автоматически без лишних вопросов"
else
    if [[ "$PANEL_BUSY" -eq 1 ]]; then
        warn "Рекомендованный порт веб-панели ${PRIMARY_PANEL_PORT}/TCP уже занят ($(port_owner tcp "$PRIMARY_PANEL_PORT"))!"
        if can_prompt_tty; then
            prompt_port_choice tcp "веб-панели" "$BEST_FREE_PANEL_PORT" PANEL_PORT "${PANEL_CANDIDATES[@]}"
        else
            PANEL_PORT="$BEST_FREE_PANEL_PORT"
            info "Автоматически выбран рекомендуемый свободный TCP-порт панели: ${PANEL_PORT}/TCP"
        fi
    elif [[ "${ASK_PORTS:-0}" == "1" ]] && can_prompt_tty; then
        prompt_port_choice tcp "веб-панели" "$PRIMARY_PANEL_PORT" PANEL_PORT "${PANEL_CANDIDATES[@]}"
    else
        PANEL_PORT="$PRIMARY_PANEL_PORT"
    fi

    if [[ "$AWG_BUSY" -eq 1 ]]; then
        warn "Рекомендованный порт AmneziaWG ${PRIMARY_AWG_PORT}/UDP уже занят ($(port_owner udp "$PRIMARY_AWG_PORT"))!"
        if can_prompt_tty; then
            prompt_port_choice udp "AmneziaWG VPN" "$BEST_FREE_AWG_PORT" AWG_PORT "${AWG_CANDIDATES[@]}"
        else
            AWG_PORT="$BEST_FREE_AWG_PORT"
            info "Автоматически выбран рекомендуемый свободный UDP-порт AmneziaWG: ${AWG_PORT}/UDP"
        fi
    elif [[ "${ASK_PORTS:-0}" == "1" ]] && can_prompt_tty; then
        prompt_port_choice udp "AmneziaWG VPN" "$PRIMARY_AWG_PORT" AWG_PORT "${AWG_CANDIDATES[@]}"
    else
        AWG_PORT="$PRIMARY_AWG_PORT"
    fi
fi

echo -e "  Панель: ${GREEN}${PANEL_PORT}/TCP${RESET}  |  AWG ${GREEN}${AWG_VERSION}${RESET}: ${GREEN}${AWG_PORT}/UDP${RESET}  |  Подсеть: ${GREEN}${AWG_SUBNET}${RESET}"
echo ""

# ── 1. Системные зависимости и авто-Swap для слабых VPS ───────
step "1/7 Подготовка сервера и системных пакетов"

ensure_low_ram_swap() {
    local mem_mb swap_mb avail_mb
    mem_mb=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 2048)
    swap_mb=$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo 0)
    avail_mb=$(df -Pm / | awk 'NR==2 {print $4}' 2>/dev/null || echo 0)

    if (( mem_mb + swap_mb < 2048 )) && [[ ! -f /swapfile ]] && (( avail_mb >= 3072 )); then
        info "Обнаружено мало памяти (${mem_mb} МБ RAM, ${swap_mb} МБ Swap). Создаю /swapfile (1536 МБ) для стабильной сборки..."
        fallocate -l 1536M /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=1536 status=none
        chmod 600 /swapfile
        mkswap /swapfile >/dev/null 2>&1
        swapon /swapfile 2>/dev/null || true
        if ! grep -q '^/swapfile ' /etc/fstab 2>/dev/null; then
            echo '/swapfile none swap sw 0 0' >> /etc/fstab
        fi
        sysctl -w vm.swappiness=20 >/dev/null 2>&1 || true
        success "Swap 1536 МБ подключён"
    fi
}

ensure_low_ram_swap

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
    curl wget git unzip ca-certificates gnupg software-properties-common \
    iptables iptables-persistent netfilter-persistent \
    iproute2 procps lsb-release openssl \
    2>&1 | grep -E "^\(Reading|Unpacking|Setting up" || true

success "Системные пакеты установлены"

# ── 2. AmneziaWG и тюнинг UDP/BBR ─────────────────────────────
step "2/7 Установка AmneziaWG и сетевая оптимизация"

if ! command -v awg &>/dev/null; then
    apt-get install -y -qq "linux-headers-$(uname -r)" 2>/dev/null || true
    add-apt-repository -y ppa:amnezia/ppa >/dev/null 2>&1
    apt-get update -qq
    apt-get install -y -qq amneziawg amneziawg-tools
    success "AmneziaWG $(awg --version 2>/dev/null | head -1) установлен"
else
    success "AmneziaWG уже установлен: $(awg --version 2>/dev/null | head -1)"
fi

cat > /etc/sysctl.d/99-awg.conf << 'SYSCTL'
net.ipv4.ip_forward=1
net.ipv6.conf.all.forwarding=1
net.core.default_qdisc=fq
net.ipv4.tcp_congestion_control=bbr
net.core.rmem_max=4194304
net.core.wmem_max=4194304
SYSCTL
sysctl -p /etc/sysctl.d/99-awg.conf -q 2>/dev/null || true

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
    curl -fsSL https://bun.sh/install | bash >/dev/null 2>&1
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

info "Установка облегчённых зависимостей..."
bun install --frozen-lockfile >/dev/null 2>&1 || bun install >/dev/null 2>&1

info "Сборка Next.js (режим экономии памяти для слабых VPS)..."
rm -rf .next
NODE_OPTIONS="--max-old-space-size=768" NEXT_TELEMETRY_DISABLED=1 bun run build

rm -rf node_modules /root/.bun/install/cache
success "Панель собрана и кэши очищены"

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

PostUp = iptables -I INPUT 1 -p udp --dport ${AWG_PORT} -j ACCEPT; iptables -I FORWARD 1 -i %i -j ACCEPT; iptables -I FORWARD 1 -o %i -j ACCEPT; iptables -t nat -A POSTROUTING -s ${AWG_SUBNET} -o ${WAN_IFACE} -j MASQUERADE; iptables -t mangle -I FORWARD 1 -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu; iptables -t mangle -I FORWARD 1 -o %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu
PostDown = iptables -D INPUT -p udp --dport ${AWG_PORT} -j ACCEPT || true; iptables -D FORWARD -i %i -j ACCEPT || true; iptables -D FORWARD -o %i -j ACCEPT || true; iptables -t nat -D POSTROUTING -s ${AWG_SUBNET} -o ${WAN_IFACE} -j MASQUERADE || true; iptables -t mangle -D FORWARD -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu || true; iptables -t mangle -D FORWARD -o %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu || true
AWG
    chmod 600 "$AWG_CONF"
}

if [[ ! -f "$AWG_CONF" ]]; then
    info "Генерация серверных ключей AWG ${AWG_VERSION}..."
    SERVER_PRIV=$(awg genkey)
    SERVER_PUB=$(echo "$SERVER_PRIV" | awg pubkey)
    HPK=$(openssl rand -base64 32)

    JC=$((RANDOM % 4 + 4))
    JMIN=$((RANDOM % 16 + 10))
    JMAX=$((JMIN + RANDOM % 35 + 30))
    # Гарантированно уникальные размеры пакетов (148+S1, 92+S2, 64+S3, 32+S4 все разные; S3 <= 60 для AmneziaVPN 5.1)
    S1=$((RANDOM % 40 + 20))
    S2=$((RANDOM % 40 + 20))
    S3=$((RANDOM % 35 + 16))
    S4=$((RANDOM % 25 + 15))
    while (( 148+S1 == 92+S2 || 148+S1 == 64+S3 || 148+S1 == 32+S4 || 92+S2 == 64+S3 || 92+S2 == 32+S4 || 64+S3 == 32+S4 || S1 == S2 || S3 == S4 )); do
        S2=$((RANDOM % 50 + 18))
        S3=$((RANDOM % 40 + 15))
        S4=$((RANDOM % 30 + 15))
    done

    H1S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 100000000 ))
    H2S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 400000000 ))
    H3S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 800000000 ))
    H4S=$(( (RANDOM * 32768 + RANDOM) % 200000000 + 1200000000 ))
    H1D=$((RANDOM % 150000 + 50000))
    H2D=$((RANDOM % 150000 + 50000))
    H3D=$((RANDOM % 150000 + 50000))
    H4D=$((RANDOM % 150000 + 50000))

    # Компактная DNS CPS-сигнатура под ya.ru в формате AmneziaVPN 5.1.1.10 (пропускается всеми операторами РФ)
    I1_QUIC="<r 2><b 0x858000010001000000000279610272750000010001c00c000100010000012c00044d5837f2>"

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
Environment=NEXT_TELEMETRY_DISABLED=1
Environment=PATH=/root/.bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Nice=5
ExecStart=/root/.bun/bin/bun --smol .next/standalone/server.js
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
