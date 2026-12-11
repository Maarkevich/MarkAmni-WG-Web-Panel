// ============================================
// quic.ts — генератор валидных QUIC v1 Initial пакетов (RFC 9000)
// Портировано из warp-generation-config.github.io (sageptr/mini_quic_generator)
// для генерации рабочих анти-DPI CPS-сигнатур I1 / I2 в AmneziaWG 2.0+
// ============================================
import crypto from 'crypto';

// Проверенные whitelisted SNI домены (из warp-generation-config)
export const QUIC_SNI_DOMAINS = [
  'cloudflare.com',
  'speed.cloudflare.com',
  'cdnjs.cloudflare.com',
  'cloudflare-dns.com',
  'yandex.ru',
  'ozon.ru',
  'mail.ru',
  'dzen.ru',
  '4pda.to',
  'wikipedia.org',
  'microsoft.com',
  'apple.com',
  'youtube.com',
  'vimeo.com',
  'pypi.org',
  'ivi.ru',
  'akbars.ru',
  'skyeng.ru',
  'naked-science.ru',
  'nplus1.ru',
  'sdamgia.ru'
];

// Проверенный статический QUIC v1 Initial пакет (Вариант 1 из warp-generation-config)
export const I1_WARP_QUIC_STATIC =
  '<b 0xc5000000010826d86f66ad7ce163000044d0281711d7710685a10bafa4d241fe2c9bf06b04d70fe08bf8179abba90d0b6a9669fe8afae5600934c2da89bcbd3c5546914323abe59e17963d18214487c24351a70f9e249d46481879825301cd0e271277d7461827f2237b6ddfda7becd1402ab7520c61bf00089f5539dea5080f287906faa23ca79ed139baa90ca7362038477e9947194c2e7285e649bd4072f5caad7a09e18ccac98a8e5d128ceb389274ec4ec83ad2df56c7bcf6f31ac46915a7d793983af1a09e7c14857efcd67f66b7c6c7caec9bfb94ce69eda984acf7d03418ffde28dfc83564b0fbd9c87da81a7c3a7d92aefb99ce6b839fb034c68f35b5c9a1c65d14e1db5d8431224f4fc46f2ff65805c69d4e6fd63b7980a938f6338ab4f5716b17730e718128fd03023cbe67e8a2333a65b9136a1a546070f62e202cd65b000fa46d8c78161fc13d231c336116bc13bcc6af8b1bce505cb47541b0b4e92ba9bc6fc1e33be808d39c97d21722cb6d13a24ab2438c6527495bded7173337a96db10e7c7cb0dff3855dba80665ff5a8f371d4d4dcb8bfbc5d51c9c882b21381c0c18b95e5372138a4c21d52255528ce197fbeb16e2d582a47cc9e19bdb50ac8df0c8984a0b302bb6e3076c26532d264a73bd3fb169d16b0ce290ed1ccb0b7b8f9030e6631ddeb5f26c69a115c89535bdacb2ce8b452d1ced9f9a89c36592bfabf4d7d037f7ed1acc846e42a7649d2abe188b10a8f3bd5b85b22b0509cb4f5ce0d43895ce52b4ca13828210ef6cf71f6cd3b6372a54ee2a49c7eee576b79f9dec4547fe91fc156d57ab0ccbfd727ebe0a825e22ce4c1a002b148481e9654db6cd53b1c24a690772e23dcf5a4c5a4fb955adfc0532d7ca36ab577929db56865b1ecb89667f5289ff0a9824d4c28045b95c06edae09429d80d2d2badc30a19acbe7e82a56ba99fb3e3238ee1e72a2445910be5d28b59337194b29256288c3ad2808f435dd46bebd9b0ccd1e7c4d0f8df811c80baa0d2f6b351e793308498bc30e5dbcab406e23776e22d97ce4ab5e963d0676e376baa13ae43d25c0d3bea1b4798afabadd78709768b9de5deba8217d744f5958d44cacf42d7ea3733375df16cded5701c6c8e8db8416c440aa1cb5db684a1a4f39e24038b90ddd35b1e5fa2c10a79180023c81b4e6bdcce0ed63357005e180b1312e5d4b33d292ca2e9bdbbae747ba15b4fc17e79d01b0c9329d201d5a64f7967832b67a8c673ca8f125c12be31d4fc22104f3e0621fa50ccc228d6bb688c3d2deb56ce547a700100b010d84d90878dc51fe67247e732ec6db944c6cec4b1608d71b0f8d471772bde6a153768fe53c9d2bf5a33630e8bdddffe8ae90ce852fb5263bd6a61df140b0fe114cca39a292e82ef0a7e4f4638b999e465e22c875bbd0310e275bb70e4f66d8da235d93011208d7dec3ead4e826d53518b53b600d30fc40ba74ebff0f6e5b99756f594827b4c18fa54d7840156b485d1c4246a78fea594fad626fb6fb7a40ecb6e3a4957a051a43bdd34ffb576dea0c55b7227df74bdd71ad9f2e28b24bee3aaafe8123f1794e7b9d67093fc1bea931f54453d9e8ceec8d568052d99a1cb2ab051ff496eaa4122156a8dd261a9da2db64c0e9555ac657794c9ff46e6c3eb7ea57dfd762033fc094e2449baf2ae5772829d0cadd95565c74015ced5bc1d559c99ec28e2799e47f0a53589cc936ce094f5e18fccd7c97ad8cff05346cf5588cbb7afa1e3>';

// Проверенный SIP INVITE + 100 Trying пресет (Вариант 3 из warp-generation-config)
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

/**
 * Генерирует валидный RFC 9000 QUIC v1 Initial пакет с указанным SNI доменом
 * в формате AmneziaWG CPS I1: `<b 0x...>`
 */
export function generateQuicI1(sni?: string): { i1: string; sni: string; hex: string } {
  const domain =
    (sni || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0] ||
    QUIC_SNI_DOMAINS[Math.floor(Math.random() * QUIC_SNI_DOMAINS.length)];

  const dcid = crypto.randomBytes(1);
  const scid = Buffer.alloc(0);
  const token = Buffer.alloc(0);
  const pkn = Buffer.from([0]);

  const clientHello = quicTlsClientHelloSniOnly(domain);
  // Level 3 splitting (как в warp-generation-config/script.js generateQuicMask)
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
