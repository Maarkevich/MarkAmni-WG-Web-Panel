// ============================================
// conf.ts — генерация серверных/клиентских конфигов, vpn:// ссылок (AmneziaVPN 5.1.1.10)
// и Mihomo / Clash.Meta профилей с умной маршрутизацией RU+AI по архитектуре KotAWG
// ============================================
import zlib from 'zlib';
import type { Client, Db } from './types';
import * as obf from './obfuscation';
import {
  resolveAllowedIps,
  KOTAWG_AI_VPN_SUFFIXES,
  KOTAWG_DOH_BLOCK_DOMAINS,
  KOTAWG_RU_DIRECT_SUFFIXES
} from './routing';

export function nextIp(db: Db): number | null {
  const used = new Set(
    db.clients.map((c) => {
      const m = String(c.ip).match(/\.(\d+)(?:\/\d+)?$/);
      return m ? parseInt(m[1], 10) : null;
    })
  );
  for (let i = 2; i <= 254; i++) {
    if (!used.has(i)) return i;
  }
  return null;
}

export function ipPrefix(subnet: string): string {
  const m = String(subnet).match(/^(\d+\.\d+\.\d+)\.\d+/);
  return m ? m[1] : '10.8.1';
}

// ---------- Серверный конфиг /etc/amnezia/amneziawg/awg0.conf ----------
// ВАЖНО: используем `iptables -I FORWARD 1` (вставка ПЕРЕД цепочками Docker и UFW)
// и TCPMSS `--clamp-mss-to-pmtu`, чтобы HTTPS/TLS не зависал на мобильных сетях с MTU 1280.
export function buildServerConf(db: Db): string {
  const s = db.settings.server;
  const postUp = [
    `iptables -I INPUT 1 -p udp --dport ${s.port} -j ACCEPT`,
    'iptables -I FORWARD 1 -i %i -j ACCEPT',
    'iptables -I FORWARD 1 -o %i -j ACCEPT',
    `iptables -t nat -A POSTROUTING -s ${s.subnet} -o ${s.wanIface} -j MASQUERADE`,
    'iptables -t mangle -I FORWARD 1 -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu',
    'iptables -t mangle -I FORWARD 1 -o %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu'
  ].join('; ');

  const postDown = [
    `iptables -D INPUT -p udp --dport ${s.port} -j ACCEPT || true`,
    'iptables -D FORWARD -i %i -j ACCEPT || true',
    'iptables -D FORWARD -o %i -j ACCEPT || true',
    `iptables -t nat -D POSTROUTING -s ${s.subnet} -o ${s.wanIface} -j MASQUERADE || true`,
    'iptables -t mangle -D FORWARD -i %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu || true',
    'iptables -t mangle -D FORWARD -o %i -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu || true'
  ].join('; ');

  const lines = [
    `# Сгенерировано MarkAmni WG Web Panel (AmneziaWG ${s.obf.version})`,
    '[Interface]',
    `Address = ${s.serverIp}`,
    `ListenPort = ${s.port}`,
    `PrivateKey = ${s.privateKey}`,
    `MTU = ${obf.mtu(s.obf)}`,
    obf.confLines(s.obf),
    `PostUp = ${postUp}`,
    `PostDown = ${postDown}`,
    ''
  ];
  for (const c of db.clients.filter((x) => x.enabled)) {
    lines.push(
      `# Клиент: ${c.name}${c.comment ? ' — ' + c.comment : ''}`,
      '[Peer]',
      `PublicKey = ${c.publicKey}`,
      `PresharedKey = ${c.presharedKey}`,
      `AllowedIPs = ${String(c.ip).includes('/') ? c.ip : c.ip + '/32'}`,
      ''
    );
  }
  return lines.join('\n');
}

// ---------- Stripped серверный конфиг для `awg syncconf` ----------
export function buildStripServerConf(db: Db): string {
  const s = db.settings.server;
  const lines = [
    '[Interface]',
    `ListenPort = ${s.port}`,
    `PrivateKey = ${s.privateKey}`,
    obf.confLines(s.obf),
    ''
  ];
  for (const c of db.clients.filter((x) => x.enabled)) {
    lines.push(
      '[Peer]',
      `PublicKey = ${c.publicKey}`,
      `PresharedKey = ${c.presharedKey}`,
      `AllowedIPs = ${String(c.ip).includes('/') ? c.ip : c.ip + '/32'}`,
      ''
    );
  }
  return lines.join('\n');
}

function getPrimarySecondaryDns(dnsStr: string): [string, string] {
  const parts = String(dnsStr || '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(x));
  return [parts[0] || '1.1.1.1', parts[1] || '1.0.0.1'];
}

// ---------- Клиентский .conf ----------
// Формат секций и ключей идентичен шаблону awg_template из AmneziaVPN 5.1.1.10
// (ImportController::extractWireGuardConfig читает `Key = Value` построчно).
export function buildClientConf(db: Db, client: Client, useDnsPlaceholders = false): string {
  const s = db.settings.server;
  const domain = db.settings.domain;
  const allowed = resolveAllowedIps(client);
  const endpoint = (domain?.useDomainAsEndpoint && domain?.name) ? domain.name : s.endpoint;
  const [dns1, dns2] = getPrimarySecondaryDns(s.dns);
  const dnsLine = useDnsPlaceholders ? '$PRIMARY_DNS, $SECONDARY_DNS' : `${dns1}, ${dns2}`;

  const obfParams = { ...s.obf, extra: String(s.obf.extra || '').replace(/sni=\S+/g, '').trim() };
  const allObfLines = obf.confLines(obfParams).split('\n').filter((line) => line.trim());

  return [
    '[Interface]',
    `Address = ${String(client.ip).includes('/') ? client.ip : client.ip + '/32'}`,
    `DNS = ${dnsLine}`,
    `PrivateKey = ${client.privateKey}`,
    `MTU = ${obf.mtu(s.obf)}`,
    ...allObfLines,
    '',
    '[Peer]',
    `PublicKey = ${s.publicKey}`,
    `PresharedKey = ${client.presharedKey}`,
    `AllowedIPs = ${allowed}`,
    `Endpoint = ${endpoint}:${s.port}`,
    `PersistentKeepalive = ${s.keepalive || 25}`,
    ''
  ].join('\n');
}

// ---------- Ссылка vpn:// для приложения AmneziaVPN 5.1.1.10 ----------
// Проверено по исходникам amnezia-client 5.1.1.10:
//  - SelfHostedUserServerConfig::fromJson / toJson (format_version = 1)
//  - AwgServerConfig::fromJson (port = QString, protocol_version = "1.5" | "2" | "3.1", subnet_address, subnet_cidr, I1..I5)
//  - AwgClientConfig::fromJson (port = int! В Qt QJsonValue("51820").toInt(0) == 0, поэтому port ОБЯЗАН быть Number!)
//  - LocalSocketController::activate (serverPort = port.toInt(), client_ip без /32, allowed_ips = QJsonArray)
export function encodeVpnPayload(json: string): string {
  const raw = Buffer.from(json, 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(raw.length, 0);
  return Buffer.concat([header, zlib.deflateSync(raw, { level: 8 })]).toString('base64url');
}

export function buildVpnLink(db: Db, client: Client): string {
  const s = db.settings.server;
  const o = s.obf;
  const hostName = (db.settings.domain?.useDomainAsEndpoint && db.settings.domain?.name)
    ? db.settings.domain.name
    : s.endpoint;
  const [dns1, dns2] = getPrimarySecondaryDns(s.dns);
  const portNum = Number(s.port) || 51820;
  const mtuStr = String(obf.mtu(o));
  const keepAliveStr = String(s.keepalive || 25);
  const allowedList = resolveAllowedIps(client).split(',').map((x) => x.trim()).filter(Boolean);
  const clientIpPlain = String(client.ip).replace(/\/\d+$/, '');

  // Внутри SelfHostedUserServerConfig AmneziaVPN 5.1.1.10 вызывает ConfiguratorBase::applyDnsToNativeConfig,
  // заменяя $PRIMARY_DNS / $SECONDARY_DNS на актуальные DNS из настроек клиента (dns1, dns2).
  const nativeConf = buildClientConf(db, client, true);

  // Точные константы из protocolConstants.h (awgV1_5="1.5", awgV2="2", awgV3="3.1")
  const protoVer = o.version === '1.5' ? '1.5' : (o.version === '3.0' || o.version === '3.1') ? '3.1' : '2';
  const containerName = o.version === '1.5' ? 'amnezia-awg' : 'amnezia-awg2';
  const [subnetAddress, subnetCidr] = String(s.subnet || '10.8.1.0/24').split('/');

  // Внутренний клиентский объект AwgClientConfig (last_config)
  const lastConfig: Record<string, unknown> = {
    H1: String(o.H1),
    H2: String(o.H2),
    H3: String(o.H3),
    H4: String(o.H4),
    Jc: String(o.Jc),
    Jmin: String(o.Jmin),
    Jmax: String(o.Jmax),
    S1: String(o.S1),
    S2: String(o.S2),
    allowed_ips: allowedList,
    clientId: client.publicKey,
    client_ip: clientIpPlain,
    client_priv_key: client.privateKey,
    client_pub_key: client.publicKey,
    config: nativeConf,
    hostName,
    mtu: mtuStr,
    persistent_keep_alive: keepAliveStr,
    port: portNum, // КРИТИЧНО: JSON Number (int), иначе Qt QJsonValue::toInt(0) вернёт 0!
    psk_key: client.presharedKey,
    server_pub_key: s.publicKey
  };

  if (o.version !== '1.5') {
    if (String(o.S3 ?? '').trim() !== '') lastConfig.S3 = String(o.S3);
    if (String(o.S4 ?? '').trim() !== '') lastConfig.S4 = String(o.S4);
    (['I1', 'I2', 'I3', 'I4', 'I5'] as const).forEach((k) => {
      if (String(o[k] ?? '').trim() !== '') lastConfig[k] = String(o[k]);
    });
  }
  if (o.version === '3.0' || o.version === '3.1') {
    (['ContentPaddingAddition', 'RekeyAfterTime', 'RekeyTimeout', 'RejectAfterTime', 'KeepaliveTimeout', 'MaxHandshakeAttempts'] as const).forEach((k) => {
      if (String(o[k] ?? '').trim() !== '') lastConfig[k] = String(o[k]);
    });
  }
  if (o.version === '3.1') {
    if (String(o.HeaderProtectionKey ?? '').trim() !== '') lastConfig.HeaderProtectionKey = String(o.HeaderProtectionKey);
    if (String(o.RandomTrailers ?? '').trim() !== '') lastConfig.RandomTrailers = String(o.RandomTrailers);
    if (String(o.DisableCookies ?? '').trim() !== '') lastConfig.DisableCookies = String(o.DisableCookies);
  }

  // Внешний серверный объект AwgServerConfig (containers[0].awg)
  const awg: Record<string, unknown> = {
    H1: String(o.H1),
    H2: String(o.H2),
    H3: String(o.H3),
    H4: String(o.H4),
    I1: o.version !== '1.5' ? String(o.I1 ?? '') : '',
    I2: o.version !== '1.5' ? String(o.I2 ?? '') : '',
    I3: o.version !== '1.5' ? String(o.I3 ?? '') : '',
    I4: o.version !== '1.5' ? String(o.I4 ?? '') : '',
    I5: o.version !== '1.5' ? String(o.I5 ?? '') : '',
    Jc: String(o.Jc),
    Jmin: String(o.Jmin),
    Jmax: String(o.Jmax),
    S1: String(o.S1),
    S2: String(o.S2),
    last_config: JSON.stringify(lastConfig),
    port: String(portNum), // В AwgServerConfig::fromJson читается через .toString()
    protocol_version: protoVer,
    subnet_address: subnetAddress || '10.8.1.0',
    subnet_cidr: subnetCidr || '24',
    transport_proto: 'udp'
  };

  if (o.version !== '1.5') {
    if (String(o.S3 ?? '').trim() !== '') awg.S3 = String(o.S3);
    if (String(o.S4 ?? '').trim() !== '') awg.S4 = String(o.S4);
  }
  if (o.version === '3.0' || o.version === '3.1') {
    (['ContentPaddingAddition', 'RekeyAfterTime', 'RekeyTimeout', 'RejectAfterTime', 'KeepaliveTimeout', 'MaxHandshakeAttempts'] as const).forEach((k) => {
      if (String(o[k] ?? '').trim() !== '') awg[k] = String(o[k]);
    });
  }
  if (o.version === '3.1') {
    if (String(o.HeaderProtectionKey ?? '').trim() !== '') awg.HeaderProtectionKey = String(o.HeaderProtectionKey);
    if (String(o.RandomTrailers ?? '').trim() !== '') awg.RandomTrailers = String(o.RandomTrailers);
    if (String(o.DisableCookies ?? '').trim() !== '') awg.DisableCookies = String(o.DisableCookies);
  }

  const payload = {
    containers: [{ awg, container: containerName }],
    defaultContainer: containerName,
    description: `${client.name} (AWG ${o.version})`,
    dns1,
    dns2,
    format_version: 1,
    hostName
  };
  return 'vpn://' + encodeVpnPayload(JSON.stringify(payload));
}

// ---------- Профиль Mihomo / Clash.Meta с умным роутингом RU + AI (архитектура KotAWG) ----------
export function buildMihomoYaml(db: Db, client: Client): string {
  const s = db.settings.server;
  const o = s.obf;
  const hostName = (db.settings.domain?.useDomainAsEndpoint && db.settings.domain?.name)
    ? db.settings.domain.name
    : s.endpoint;
  const [dns1, dns2] = getPrimarySecondaryDns(s.dns);
  const clientIpPlain = String(client.ip).replace(/\/\d+$/, '');
  const fmtH = (v: string) => (/^\d+$/.test(String(v).trim()) ? String(v).trim() : `"${String(v).trim()}"`);

  const awgOpts: string[] = [
    `      jc: ${o.Jc}`,
    `      jmin: ${o.Jmin}`,
    `      jmax: ${o.Jmax}`,
    `      s1: ${o.S1}`,
    `      s2: ${o.S2}`
  ];
  if (o.version !== '1.5') {
    if (String(o.S3 ?? '').trim() !== '') awgOpts.push(`      s3: ${o.S3}`);
    if (String(o.S4 ?? '').trim() !== '') awgOpts.push(`      s4: ${o.S4}`);
  }
  awgOpts.push(
    `      h1: ${fmtH(o.H1)}`,
    `      h2: ${fmtH(o.H2)}`,
    `      h3: ${fmtH(o.H3)}`,
    `      h4: ${fmtH(o.H4)}`
  );
  if (o.version !== '1.5') {
    (['I1', 'I2', 'I3', 'I4', 'I5'] as const).forEach((k) => {
      const val = String(o[k] ?? '').trim();
      if (val) awgOpts.push(`      ${k.toLowerCase()}: "${val.replace(/"/g, '\\"')}"`);
    });
  }
  if (o.version === '3.0' || o.version === '3.1') {
    if (o.ContentPaddingAddition) awgOpts.push(`      content-padding-addition: "${o.ContentPaddingAddition}"`);
    if (o.RekeyAfterTime) awgOpts.push(`      rekey-after-time: "${o.RekeyAfterTime}"`);
    if (o.RekeyTimeout) awgOpts.push(`      rekey-timeout: "${o.RekeyTimeout}"`);
    if (o.RejectAfterTime) awgOpts.push(`      reject-after-time: "${o.RejectAfterTime}"`);
    if (o.KeepaliveTimeout) awgOpts.push(`      keepalive-timeout: "${o.KeepaliveTimeout}"`);
    if (o.MaxHandshakeAttempts) awgOpts.push(`      max-handshake-attempts: "${o.MaxHandshakeAttempts}"`);
  }
  if (o.version === '3.1') {
    if (o.HeaderProtectionKey) awgOpts.push(`      header-protection-key: "${o.HeaderProtectionKey}"`);
    if (String(o.RandomTrailers || '').toLowerCase() === 'on') awgOpts.push('      random-trailers: true');
    if (String(o.DisableCookies || '').toLowerCase() === 'on') awgOpts.push('      disable-cookies: true');
  }

  const dohRejectRules = [
    ...KOTAWG_DOH_BLOCK_DOMAINS.map((d) => `  - DOMAIN,${d},REJECT`),
    '  - DST-PORT,853,REJECT'
  ];
  const aiVpnRules = KOTAWG_AI_VPN_SUFFIXES.map((d) => `  - DOMAIN-SUFFIX,${d},VPN`);
  const ruDirectRules = [
    ...KOTAWG_RU_DIRECT_SUFFIXES.map((d) => `  - DOMAIN-SUFFIX,${d},DIRECT`),
    '  - GEOIP,RU,DIRECT,no-resolve'
  ];

  return [
    `# Сгенерировано MarkAmni WG Web Panel по правилам умной маршрутизации KotAWG`,
    `# Клиент: ${client.name} | Сервер: ${hostName}:${s.port} (AWG ${o.version})`,
    `# Совместимо с Mihomo / Clash Verge Rev / FlClash / Stash / Nekobox`,
    'mixed-port: 7897',
    'allow-lan: false',
    'mode: rule',
    'log-level: info',
    'ipv6: false',
    'unified-delay: true',
    'tcp-concurrent: false',
    '',
    'sniffer:',
    '  enable: true',
    '  override-destination: true',
    '  sniff:',
    '    HTTP:',
    '      ports: [80, 8080-8880]',
    '      override-destination: true',
    '    TLS:',
    '      ports: [443, 8443]',
    '    QUIC:',
    '      ports: [443, 8443]',
    '',
    'dns:',
    '  enable: true',
    '  ipv6: false',
    '  enhanced-mode: fake-ip',
    '  fake-ip-range: 198.19.0.1/16',
    '  fake-ip-filter:',
    '    - "+.lan"',
    '    - "+.local"',
    '    - "dns.msftncsi.com"',
    '    - "www.msftncsi.com"',
    '    - "www.msftconnecttest.com"',
    '    - "time.windows.com"',
    '    - "time.apple.com"',
    '    - "+.ntp.org"',
    '    - "+.ru"',
    '    - "+.xn--p1ai"',
    '  default-nameserver:',
    '    - 77.88.8.8',
    '    - 1.1.1.1',
    '  nameserver:',
    '    - https://1.1.1.1/dns-query#VPN',
    '    - https://8.8.8.8/dns-query#VPN',
    '  nameserver-policy:',
    '    "geosite:category-ru,ru,xn--p1ai":',
    '      - 77.88.8.8',
    '      - 77.88.8.1',
    '',
    'proxies:',
    `  - name: "AWG-${client.name}"`,
    '    type: wireguard',
    `    server: ${hostName}`,
    `    port: ${s.port}`,
    `    ip: ${clientIpPlain}`,
    `    private-key: "${client.privateKey}"`,
    `    public-key: "${s.publicKey}"`,
    `    pre-shared-key: "${client.presharedKey}"`,
    '    allowed-ips: ["0.0.0.0/0"]',
    '    udp: true',
    `    mtu: ${obf.mtu(o)}`,
    `    persistent-keepalive: ${s.keepalive || 25}`,
    '    remote-dns-resolve: true',
    `    dns: [${dns1}, ${dns2}]`,
    '    amnezia-wg-option:',
    ...awgOpts,
    '',
    'proxy-groups:',
    '  - name: "VPN"',
    '    type: select',
    '    proxies:',
    `      - "AWG-${client.name}"`,
    '      - DIRECT',
    '',
    'rules:',
    '  # Локальные сети — напрямую (без петли маршрутизации)',
    '  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
    '  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
    '  - IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
    '  - IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
    '  - IP-CIDR,169.254.0.0/16,DIRECT,no-resolve',
    '  # Защита от утечек браузерного DoH (KotAWG)',
    ...dohRejectRules,
    '  # Приоритет №1: Google (вкл. google.ru), YouTube, ChatGPT, Claude, Gemini — строго через VPN',
    ...aiVpnRules,
    '  # Приоритет №2: Российские сайты, банки, Госуслуги и маркетплейсы — напрямую мимо VPN',
    ...ruDirectRules,
    '  # Весь остальной трафик — через VPN',
    '  - MATCH,VPN',
    ''
  ].join('\n');
}

// Декодирование vpn:// (для самопроверки и отладки)
export function decodeVpnLink(link: string): unknown | null {
  try {
    const b64 = link.replace(/^vpn:\/\//, '');
    const buf = Buffer.from(b64, 'base64url');
    const size = buf.readUInt32BE(0);
    const json = zlib.inflateSync(buf.subarray(4)).toString('utf8');
    if (Buffer.byteLength(json, 'utf8') !== size) console.warn('[conf] vpn:// размер не совпадает');
    return JSON.parse(json);
  } catch {
    return null;
  }
}
