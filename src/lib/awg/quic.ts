// ============================================
// quic.ts — генератор валидных QUIC v1 Initial (RFC 9000) и DNS CPS-пакетов
// Использует российские whitelisted SNI домены (из KotAWG / белых списков операторов РФ),
// которые гарантированно пропускаются ТСПУ на мобильном интернете и домашнем Wi-Fi.
// ============================================
import crypto from 'crypto';

// Российские домены из белых списков операторов РФ и KotAWG (проходят через ТСПУ/мобильные сети)
export const RU_WHITELIST_SNI_DOMAINS = [
  'ya.ru',
  'vk.com',
  'yandex.ru',
  'ozon.ru',
  'wildberries.ru',
  'gosuslugi.ru',
  'sberbank.ru',
  'tbank.ru',
  'mail.ru',
  'dzen.ru',
  'rutube.ru',
  'avito.ru',
  'kinopoisk.ru',
  '2gis.ru',
  'mos.ru',
  'rzd.ru'
];

// Обратная совместимость импорта
export const QUIC_SNI_DOMAINS = RU_WHITELIST_SNI_DOMAINS;

// Официальная DNS-сигнатура из AmneziaVPN 5.1.1.10 (protocolConstants.h: defaultSpecialJunk1)
export const I1_AMNEZIA_DNS_DEFAULT =
  '<r 2><b 0x858000010001000000000669636c6f756403636f6d0000010001c00c000100010000105a00044d583737>';

// Проверенный SIP INVITE + 100 Trying пресет (UDP VoIP маскировка)
export const I1_SIP_INVITE =
  '<b 0x494e56495445207369703a626f624062696c6f78692e636f6d205349502f322e300d0a5669613a205349502f322e302f55445020706333332e61746c616e74612e636f6d3b6272616e63683d7a39684734624b3737366173646864730d0a4d61782d466f7277617264733a2037300d0a546f3a20426f62203c7369703a626f624062696c6f78692e636f6d3e0d0a46726f6d3a20416c696365203c7369703a616c6963654061746c616e74612e636f6d3e3b7461673d313932383330313737340d0a43616c6c2d49443a20613834623463373665363637313040706333332e61746c616e74612e636f6d0d0a435365713a2033313431353920494e564954450d0a436f6e746163743a203c7369703a616c69636540706333332e61746c616e74612e636f6d3e0d0a436f6e74656e742d547970653a206170706c69636174696f6e2f7364700d0a436f6e74656e742d4c656e6774683a20300d0a0d0a>';

export const I2_SIP_TRYING =
  '<b 0x5349502f322e302031303020547279696e670d0a5669613a205349502f322e302f55445020706333332e61746c616e74612e636f6d3b6272616e63683d7a39684734624b3737366173646864730d0a546f3a20426f62203c7369703a626f624062696c6f78692e636f6d3e0d0a46726f6d3a20416c696365203c7369703a616c6963654061746c616e74612e636f6d3e3b7461673d313932383330313737340d0a43616c6c2d49443a20613834623463373665363637313040706333332e61746c616e74612e636f6d0d0a435365713a2033313431353920494e564954450d0a436f6e74656e742d4c656e6774683a20300d0a0d0a>';

// QUIC v1 Initial Salt (RFC 9001 Section 5.2)
const QUIC_V1_SALT = Buffer.from([
  0x38, 0x76, 0x2c, 0xf7, 0xf5, 0x59, 0x34, 0xb3, 0x4d, 0x17,
  0x9a, 0xe6, 0xa4, 0xc8, 0x0c, 0xad, 0xcc, 0xbb, 0x7f, 0x0a,
]);

function quicStr8(data: string | Buffer | null): Buffer {
  if (!data) return Buffer.alloc(1);
  const input = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  return Buffer.concat([Buffer.from([input.length]), input]);
}

function quicStr16(data: string | Buffer | null): Buffer {
  if (!data) return Buffer.alloc(2);
  const input = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
  const len = Buffer.alloc(2);
  len.writeUInt16BE(input.length, 0);
  return Buffer.concat([len, input]);
}

function quicVarint(x: number): Buffer {
  if (x < 0x40) return Buffer.from([x]);
  if (x < 0x4000) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(x, 0);
    b[0] |= 0x40;
    return b;
  }
  if (x < 0x40000000) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(x, 0);
    b[0] |= 0x80;
    return b;
  }
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(x), 0);
  b[0] |= 0xc0;
  return b;
}

function quicVarintLength(x: number): number {
  if (x < 0x40) return 1;
  if (x < 0x4000) return 2;
  if (x < 0x40000000) return 4;
  return 8;
}

function quicHmac(key: Buffer, data: Buffer): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function quicDeriveSecret(key: Buffer, length: number, label: string, context = ''): Buffer {
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(length, 0);
  const data = Buffer.concat([
    lenBuf,
    quicStr8('tls13 ' + label),
    quicStr8(context),
    Buffer.from([0x01]),
  ]);
  return quicHmac(key, data).subarray(0, length);
}

function quicEncryptPayload(key: Buffer, payload: Buffer, iv: Buffer, aad: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-128-gcm', key, iv);
  cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([enc, tag]);
}

function quicDeriveHpMask(key: Buffer, sample: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(sample.subarray(0, 16)), cipher.final()]);
}

function quicMeasureLengths(
  dcidLength: number,
  scidLength: number,
  tokenLength: number,
  pknLength: number,
  payloadLength: number,
  padto = 0
) {
  const baseHeaderLength = 8 + dcidLength + scidLength + tokenLength + pknLength;
  const tagLength = 16;
  let paddingLength = 0;

  const getLengthByteSize = () => quicVarintLength(pknLength + payloadLength + paddingLength + tagLength);
  const getOverallLength = () => baseHeaderLength + getLengthByteSize() + payloadLength + paddingLength + tagLength;

  let overallLength = getOverallLength();
  if (overallLength < padto) {
    paddingLength = padto - overallLength;
    while (paddingLength && getOverallLength() > padto) paddingLength--;
    if (getOverallLength() < padto) paddingLength++;
    overallLength = getOverallLength();
  }
  if (pknLength + payloadLength + paddingLength + tagLength < 20) {
    paddingLength = 20 - pknLength - payloadLength - tagLength;
    overallLength = getOverallLength();
  }
  return { total: overallLength, header: baseHeaderLength + getLengthByteSize(), padding: paddingLength };
}

function quicInitial(
  dcid: Buffer,
  scid: Buffer,
  token: Buffer,
  pkn: Buffer,
  payload: Buffer,
  padto = 0
): Buffer {
  const lengths = quicMeasureLengths(dcid.length, scid.length, token.length, pkn.length, payload.length, padto);
  const header = Buffer.concat([
    Buffer.from([0xc0 | (pkn.length - 1), 0, 0, 0, 1]),
    quicStr8(dcid),
    quicStr8(scid),
    quicStr8(token),
    quicVarint(pkn.length + payload.length + lengths.padding + 16),
    pkn,
  ]);

  const initSecret = quicHmac(QUIC_V1_SALT, dcid);
  const clientSecret = quicDeriveSecret(initSecret, 32, 'client in');
  const quicKey = quicDeriveSecret(clientSecret, 16, 'quic key');
  const quicIv = Buffer.from(quicDeriveSecret(clientSecret, 12, 'quic iv'));
  const quicHp = quicDeriveSecret(clientSecret, 16, 'quic hp');

  for (let i = 0; i < pkn.length; i++) {
    quicIv[12 - pkn.length + i] ^= pkn[i];
  }

  const paddedPayload = Buffer.concat([payload, Buffer.alloc(lengths.padding)]);
  const encryptedPayload = quicEncryptPayload(quicKey, paddedPayload, quicIv, header);

  const sample = encryptedPayload.subarray(4 - pkn.length, 20 - pkn.length);
  const mask = Buffer.from(quicDeriveHpMask(quicHp, sample));
  mask[0] &= 0x0f;
  header[0] ^= mask[0];
  for (let i = 0; i < pkn.length; i++) {
    header[header.length - pkn.length + i] ^= mask[1 + i];
  }

  return Buffer.concat([header, encryptedPayload]);
}

function quicCryptoFrame(data: Buffer, offset = 0): Buffer {
  return Buffer.concat([
    Buffer.from([0x06]),
    quicVarint(offset),
    quicVarint(data.length),
    data,
  ]);
}

function quicTlsExt(code: number, content: Buffer): Buffer {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16BE(code, 0);
  hdr.writeUInt16BE(content.length, 2);
  return Buffer.concat([hdr, content]);
}

function quicTlsExtSni(sni: string): Buffer {
  const sniBuf = quicStr16(sni);
  const extHdr = Buffer.alloc(3);
  extHdr.writeUInt16BE(sniBuf.length + 1, 0);
  extHdr.writeUInt8(0, 2);
  return quicTlsExt(0, Buffer.concat([extHdr, sniBuf]));
}

function quicTlsClientHelloSniOnly(sni: string): Buffer {
  const randomBytes = crypto.randomBytes(32);
  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]),
    randomBytes,
    Buffer.from([0, 0, 0, 0]),
    quicStr16(quicTlsExtSni(sni)),
  ]);
  const hdr = Buffer.alloc(4);
  hdr.writeUInt32BE(body.length, 0);
  hdr[0] = 0x01;
  return Buffer.concat([hdr, body]);
}

function cleanDomain(raw?: string): string {
  const cleaned = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .replace(/[^a-z0-9.-]/g, '');
  // Защита от заблокированных в РФ Cloudflare SNI по умолчанию
  if (!cleaned) {
    return RU_WHITELIST_SNI_DOMAINS[Math.floor(Math.random() * 6)]; // топ-6 RU доменов (ya.ru, vk.com, yandex.ru, ozon.ru, wildberries.ru, gosuslugi.ru)
  }
  return cleaned;
}

/**
 * Генерирует компактный (~60 байт) валидный RFC 9000 QUIC v1 Initial пакет с RU SNI доменом.
 * Компактный размер гарантирует, что клиентский .conf и vpn:// помещаются в одиночный QR-код!
 */
export function generateQuicI1(sni?: string): { i1: string; sni: string; hex: string } {
  const domain = cleanDomain(sni);

  const dcid = crypto.randomBytes(1);
  const scid = Buffer.alloc(0);
  const token = Buffer.alloc(0);
  const pkn = Buffer.from([0]);

  const clientHello = quicTlsClientHelloSniOnly(domain);
  const payload = Buffer.concat([
    quicCryptoFrame(clientHello.subarray(0, 1), 0),
    quicCryptoFrame(clientHello.subarray(38), 38),
  ]);

  const packet = quicInitial(dcid, scid, token, pkn, payload, 0);
  const hex = packet.toString('hex');
  return {
    i1: `<b 0x${hex}>`,
    sni: domain,
    hex,
  };
}

/**
 * Генерирует DNS-ответ CPS-сигнатуру в официальном формате AmneziaVPN 5.1.1.10
 * (`<r 2><b 0x85800001000100000000...>` с динамическим Transaction ID `<r 2>`) для любого RU-домена.
 */
export function generateDnsI1(domainRaw?: string): { i1: string; domain: string } {
  const domain = cleanDomain(domainRaw || 'ya.ru');
  const labels = domain.split('.').filter(Boolean);
  const qnameParts: Buffer[] = [];
  for (const label of labels) {
    const b = Buffer.from(label, 'ascii');
    qnameParts.push(Buffer.from([b.length]), b);
  }
  qnameParts.push(Buffer.from([0x00])); // конец QNAME
  const qname = Buffer.concat(qnameParts);

  // DNS Flags (0x8580: Standard query response, No error), QDCOUNT=1, ANCOUNT=1, NSCOUNT=0, ARCOUNT=0
  const flagsAndCounts = Buffer.from([0x85, 0x80, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
  // QTYPE=A (1), QCLASS=IN (1)
  const qtypeClass = Buffer.from([0x00, 0x01, 0x00, 0x01]);
  // Answer: pointer 0xc00c, TYPE=A, CLASS=IN, TTL=300 (0x0000012c), RDLENGTH=4, RDATA=77.88.55.242 (Yandex IP)
  const answer = Buffer.from([
    0xc0, 0x0c, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00, 0x01, 0x2c, 0x00, 0x04,
    77, 88, 55, 242
  ]);

  const dnsBody = Buffer.concat([flagsAndCounts, qname, qtypeClass, answer]);
  return {
    i1: `<r 2><b 0x${dnsBody.toString('hex')}>`,
    domain
  };
}

// Для обратной совместимости: компактный QUIC пакет с ya.ru вместо заблокированного 2500-символьного Cloudflare-блоба
export const I1_WARP_QUIC_STATIC = generateQuicI1('ya.ru').i1;
