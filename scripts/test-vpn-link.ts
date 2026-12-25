// Тест формата vpn://, .conf и Mihomo YAML — полная проверка по исходникам AmneziaVPN 5.1.1.10
import zlib from 'zlib';
import fs from 'fs';
import os from 'os';
import path from 'path';
import assert from 'assert';

process.env.PANEL_DATA_DIR = path.join(os.tmpdir(), 'awg-test-' + Date.now());

const { buildVpnLink, buildClientConf, buildServerConf, buildMihomoYaml, decodeVpnLink } = await import('../src/lib/awg/conf');
const obf = await import('../src/lib/awg/obfuscation');
const quic = await import('../src/lib/awg/quic');
const store = await import('../src/lib/awg/store');

store.load();
const db = store.get();
db.settings.server.endpoint = '168.222.253.35';
db.settings.server.port = 4500;
db.settings.server.publicKey = 'eK5vGXJ0mP0uCT9AkVHIDsRDLv+NmD4VBp+ZbN5dMnk=';
db.settings.server.privateKey = 'yK3sVbJv0M6eQJ0yZ0hB9vXeN5bqZJ0hB9vXeN5bqZJ0=';

const client = {
  id: 'test-1',
  name: 'TestPhone',
  comment: 'AmneziaVPN 5.1.1.10 check',
  ip: '10.8.1.2/32',
  mode: 'full' as const,
  allowedIps: '',
  privateKey: 'yK3sVbJv0M6eQJ0yZ0hB9vXeN5bqZJ0hB9vXeN5bqZJ0=',
  publicKey: 'eK5vGXJ0mP0uCT9AkVHIDsRDLv+NmD4VBp+ZbN5dMnk=',
  presharedKey: 'aK3sVbJv0M6eQJ0yZ0hB9vXeN5bqZJ0hB9vXeN5bqZJ0=',
  enabled: true,
  trafficLimitGb: 0,
  expiresAt: '',
  createdAt: new Date().toISOString(),
  usage: { rx: 0, tx: 0, online: false, lastHandshake: '—' }
};

for (const ver of ['1.5', '2.0', '3.1'] as const) {
  db.settings.server.obf = obf.generate(ver, { sni: 'ya.ru' });
  const o = db.settings.server.obf;

  // 1. Проверка инвариантов AmneziaVPN 5.1.1.10 (AwgProtocolConfig::isPacketSizeEqual & protocolConstants.h)
  assert.strictEqual(
    obf.hasPacketSizeCollision(Number(o.S1), Number(o.S2), ver === '1.5' ? 0 : Number(o.S3), ver === '1.5' ? 0 : Number(o.S4), ver !== '1.5'),
    false,
    `Packet size collision in ${ver}`
  );
  assert.ok(Number(o.S1) <= 150 && Number(o.S2) <= 150, `S1/S2 <= 150 in ${ver}`);
  if (ver !== '1.5') {
    assert.ok(Number(o.S3) <= 64, `S3 <= 64 in ${ver} (got ${o.S3})`);
    assert.ok(Number(o.S4) <= 48, `S4 <= 48 in ${ver} (got ${o.S4})`);
    assert.ok(o.I1.startsWith('<b 0x'), `I1 must be CPS hex tag in ${ver}`);
    assert.ok(o.I1.length < 400, `I1 must be compact (<400 chars) for QR & RU MTU, got ${o.I1.length}`);
  }

  // 2. Проверка vpn:// по логике Qt SelfHostedUserServerConfig + AwgServerConfig + AwgClientConfig
  const link = buildVpnLink(db, client);
  assert.ok(link.startsWith('vpn://'), 'Starts with vpn://');
  assert.ok(link.length < 2200, `Compact vpn:// length for QR (${link.length})`);

  const buf = Buffer.from(link.slice(6), 'base64url');
  const expectedLen = buf.readUInt32BE(0);
  const inflated = zlib.inflateSync(buf.subarray(4));
  assert.strictEqual(inflated.length, expectedLen, 'Qt qCompress 4-byte BE length matches');

  const payload = JSON.parse(inflated.toString('utf8'));
  assert.strictEqual(payload.format_version, 1, 'SelfHostedUserServerConfig format_version === 1');
  assert.strictEqual(payload.hostName, '168.222.253.35');
  assert.strictEqual(payload.defaultContainer, ver === '1.5' ? 'amnezia-awg' : 'amnezia-awg2');

  const awg = payload.containers[0].awg;
  const expectedProtoVer = ver === '1.5' ? '1.5' : ver === '2.0' ? '2' : '3.1';
  assert.strictEqual(awg.protocol_version, expectedProtoVer, `protocol_version for ${ver}`);
  assert.strictEqual(typeof awg.port, 'string', 'AwgServerConfig.port is QString');
  assert.strictEqual(awg.port, '4500');
  assert.strictEqual(awg.transport_proto, 'udp');

  const lastCfg = JSON.parse(awg.last_config);
  // КРИТИЧНЫЙ БАГ Qt QJsonValue::toInt(0): port в last_config ОБЯЗАН быть числом!
  assert.strictEqual(typeof lastCfg.port, 'number', 'AwgClientConfig.port MUST be JSON Number for Qt toInt()');
  assert.strictEqual(lastCfg.port, 4500);
  assert.strictEqual(lastCfg.client_ip, '10.8.1.2', 'client_ip without /32');
  assert.ok(Array.isArray(lastCfg.allowed_ips), 'allowed_ips is JSON array');
  assert.ok(lastCfg.config.includes('DNS = $PRIMARY_DNS, $SECONDARY_DNS'), 'Native config inside vpn:// uses Amnezia DNS placeholders');

  if (ver === '3.1') {
    assert.strictEqual(Buffer.from(awg.HeaderProtectionKey, 'base64').length, 32, '3.1 HPK is 32 bytes');
    assert.strictEqual(lastCfg.HeaderProtectionKey, awg.HeaderProtectionKey);
    assert.strictEqual(lastCfg.RandomTrailers, 'on');
  }

  // 3. Проверка клиентского .conf и серверного awg0.conf
  const clientConf = buildClientConf(db, client);
  assert.ok(!clientConf.includes('$PRIMARY_DNS'), 'Direct .conf has real DNS IPs, not placeholders');
  assert.ok(clientConf.includes('Endpoint = 168.222.253.35:4500'));

  const serverConf = buildServerConf(db);
  assert.ok(serverConf.includes('iptables -I FORWARD 1 -i %i -j ACCEPT'), 'Server PostUp inserts before Docker/UFW');
  assert.ok(serverConf.includes('TCPMSS --clamp-mss-to-pmtu'), 'Server PostUp clamps TCP MSS');

  // 4. Проверка Mihomo / KotAWG YAML
  const yaml = buildMihomoYaml(db, client);
  assert.ok(yaml.includes('type: wireguard') && yaml.includes('amnezia-wg-option:'), 'Mihomo YAML has amnezia-wg-option');
  assert.ok(yaml.includes('DOMAIN-SUFFIX,gosuslugi.ru,DIRECT') && yaml.includes('DOMAIN-SUFFIX,chatgpt.com,VPN'), 'KotAWG RU+AI routing rules present');

  console.log(`[OK] AWG ${ver}: vpn:// (${link.length} chars), proto=${awg.protocol_version}, port=${lastCfg.port} (${typeof lastCfg.port}), I1=${o.I1?.length || 0} chars`);
}

// 5. Проверка 200 итераций генератора на отсутствие коллизий размеров пакетов
for (let i = 0; i < 200; i++) {
  const g = obf.generate('3.1', { sni: quic.RU_WHITELIST_SNI_DOMAINS[i % quic.RU_WHITELIST_SNI_DOMAINS.length] });
  assert.strictEqual(obf.hasPacketSizeCollision(Number(g.S1), Number(g.S2), Number(g.S3), Number(g.S4), true), false, `Collision at iter ${i}`);
  assert.ok(Number(g.S3) <= 64, `S3 > 64 at iter ${i}`);
}
console.log('[OK] 200 итераций генератора AWG 3.1 с РФ-SNI без единой коллизии размеров пакетов');

// 6. Проверка nolocal и обновлённого режима ru ("РФ напрямую, остальное в VPN")
const nolocalClient = { ...client, mode: 'nolocal' as const };
const nolocalConf = buildClientConf(db, nolocalClient);
const allowedLine = nolocalConf.split('\n').find((l) => l.startsWith('AllowedIPs = '))!;
assert.ok(!allowedLine.includes(':'), 'nolocal AllowedIPs has no IPv6 (AmneziaVPN 5.1.1.10 compatibility)');

const ruBypassClient = { ...client, mode: 'ru' as const };
const ruBypassConf = buildClientConf(db, ruBypassClient);
const ruAllowed = ruBypassConf.split('\n').find((l) => l.startsWith('AllowedIPs = '))!.replace('AllowedIPs = ', '');
const ruCidrs = ruAllowed.split(',').map((x) => x.trim()).filter(Boolean);
const ipToInt = (ip: string) => ip.split('.').map(Number).reduce((a, b) => ((a << 8) | b) >>> 0, 0);
const inCidrs = (ip: string) => {
  const n = ipToInt(ip);
  return ruCidrs.some((c) => {
    const [base, bitsStr] = c.split('/');
    const bits = Number(bitsStr);
    const mask = bits === 0 ? 0 : ((0xffffffff << (32 - bits)) >>> 0);
    return ((n & mask) >>> 0) === ((ipToInt(base) & mask) >>> 0);
  });
};
assert.strictEqual(inCidrs('77.88.55.242'), false, 'ya.ru MUST bypass VPN (direct)');
assert.strictEqual(inCidrs('194.54.14.131'), false, 'sberbank.ru MUST bypass VPN (direct)');
assert.strictEqual(inCidrs('213.59.254.8'), false, 'gosuslugi.ru MUST bypass VPN (direct)');
assert.strictEqual(inCidrs('192.168.1.50'), false, 'Home LAN 192.168.x.x MUST bypass VPN (direct)');
assert.strictEqual(inCidrs('157.240.22.35'), true, 'Meta Quest / Oculus MUST route via VPN');
assert.strictEqual(inCidrs('142.250.74.78'), true, 'YouTube MUST route via VPN');
assert.strictEqual(inCidrs('172.64.155.209'), true, 'ChatGPT MUST route via VPN');
assert.strictEqual(inCidrs('1.1.1.1'), true, 'DNS 1.1.1.1 MUST route via VPN');
console.log(`[OK] Режим ru ("РФ напрямую, остальное в VPN"): ${ruCidrs.length} CIDR, банки/Яндекс/Госуслуги/LAN -> DIRECT, Meta Quest/YouTube/ChatGPT/DNS -> VPN`);

assert.ok(decodeVpnLink(buildVpnLink(db, client)), 'decodeVpnLink roundtrip ok');
fs.rmSync(process.env.PANEL_DATA_DIR, { recursive: true, force: true });
console.log('\nВСЕ ПРОВЕРКИ СОВМЕСТИМОСТИ С AMNEZIAVPN 5.1.1.10 УСПЕШНО ПРОЙДЕНЫ!');
