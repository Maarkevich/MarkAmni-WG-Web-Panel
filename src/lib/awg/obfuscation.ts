// ============================================
// obfuscation.ts — параметры обфускации AWG 1.5 / 2.0 / 3.0 / 3.1
// Строго соответствует проверкам AmneziaVPN 5.1.1.10 (awgProtocolConfig.cpp / protocolConstants.h):
//  - S1, S2 ∈ 15..130 (лимит клиента ≤ 150)
//  - S3 ∈ 15..60 (лимит клиента cookieReplyPacketJunkSizeMax = 64!)
//  - S4 ∈ 15..60 (≥ 12 для HeaderProtectionKey)
//  - Уникальность размеров всех 4 типов пакетов: 148+S1, 92+S2, 64+S3, 32+S4 не должны совпадать!
//  - H1..H4 — непересекающиеся диапазоны (для 2.0+) или уникальные числа (1.5)
//  - I1 — компактный QUIC v1 Initial с RU whitelisted SNI (ya.ru/vk.com/ozon.ru) или DNS/SIP
// ============================================
import crypto from 'crypto';
import type { AwgVersion, ObfParams } from './types';
import { defaultObf } from './store';
import {
  generateQuicI1,
  generateDnsI1,
  I1_AMNEZIA_DNS_DEFAULT,
  I1_SIP_INVITE,
  I2_SIP_TRYING
} from './quic';

export const I1_QUIC_DEFAULT = I1_AMNEZIA_DNS_DEFAULT;
export const I2_QUIC_DEFAULT = '';

const MSG_INIT = 148;
const MSG_RESP = 92;
const MSG_COOKIE = 64;
const MSG_TRANSPORT = 32;

function ri(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// Проверка коллизии итоговых размеров пакетов (точная копия AwgProtocolConfig::isPacketSizeEqual из AmneziaVPN 5.1.1.10)
export function hasPacketSizeCollision(s1: number, s2: number, s3 = 0, s4 = 0, checkV2 = true): boolean {
  const initSize = MSG_INIT + s1;
  const respSize = MSG_RESP + s2;
  if (initSize === respSize) return true;
  if (!checkV2) return false;
  const cookieSize = MSG_COOKIE + s3;
  const transportSize = MSG_TRANSPORT + s4;
  const sizes = [initSize, respSize, cookieSize, transportSize];
  return new Set(sizes).size !== sizes.length;
}

// Уникальные непересекающиеся числа/диапазоны для H1..H4 (упорядоченные по возрастанию, как в AmneziaVPN)
function genHeaders(asRanges: boolean): { H1: string; H2: string; H3: string; H4: string } {
  if (!asRanges) {
    const base = ri(100000, 400000000);
    return {
      H1: String(base),
      H2: String(base + ri(1000000, 50000000)),
      H3: String(base + ri(60000000, 150000000)),
      H4: String(base + ri(160000000, 300000000))
    };
  }
  const bands: [number, number][] = [
    [100000000, 350000000],
    [400000000, 750000000],
    [800000000, 1250000000],
    [1300000000, 1900000000]
  ];
  const out = bands.map(([lo, hi]) => {
    const start = ri(lo, hi - 300000);
    const end = start + ri(50000, 200000);
    return `${start}-${end}`;
  });
  return { H1: out[0], H2: out[1], H3: out[2], H4: out[3] };
}

function genUniquePadding(v2: boolean): { S1: number; S2: number; S3: number; S4: number } {
  for (let attempt = 0; attempt < 500; attempt++) {
    const S1 = ri(15, 110);
    const S2 = ri(15, 110);
    const S3 = v2 ? ri(15, 60) : 0; // <= 64 (cookieReplyPacketJunkSizeMax в AmneziaVPN 5.1.1.10)
    const S4 = v2 ? ri(15, 48) : 0; // >= 12 для HeaderProtectionKey, небольшой оверхед на транспорт
    if (!hasPacketSizeCollision(S1, S2, S3, S4, v2) && S1 !== S2 && (!v2 || S3 !== S4)) {
      return { S1, S2, S3, S4 };
    }
  }
  return { S1: 24, S2: 38, S3: 20, S4: 16 }; // 172, 130, 84, 48 — все уникальны
}

// Случайные диапазоны таймеров и паддинга AWG 3.0 / 3.1 (совместимы с AmneziaVPN 5.1.1.10)
export function randomAwg3Timers() {
  const rng = (minLow: number, minHigh: number, maxLow: number, maxHigh: number) =>
    `${ri(minLow, minHigh)}-${ri(maxLow, maxHigh)}`;
  return {
    ContentPaddingAddition: rng(10, 35, 50, 100),
    MaxHandshakeAttempts: rng(12, 16, 18, 25),
    KeepaliveTimeout: rng(5, 9, 12, 20),
    RejectAfterTime: rng(150, 165, 175, 196),
    RekeyAfterTime: rng(100, 115, 120, 135),
    RekeyTimeout: rng(3, 5, 7, 10)
  };
}

// Генерация полного набора параметров под версию протокола (1.5 / 2.0 / 3.0 / 3.1)
export function generate(
  version: AwgVersion = '3.1',
  opts?: { sni?: string; maskType?: 'quic_sni' | 'dns_ru' | 'amnezia_dns' | 'quic_static' | 'sip'; useHpk?: boolean }
): ObfParams {
  const obf = defaultObf(version);
  const isV2Plus = version !== '1.5';
  const pad = genUniquePadding(isV2Plus);

  obf.Jc = ri(4, 7);
  obf.Jmin = ri(10, 25);
  obf.Jmax = obf.Jmin + ri(30, 55);
  obf.S1 = pad.S1;
  obf.S2 = pad.S2;

  if (version === '1.5') {
    obf.S3 = '';
    obf.S4 = '';
    Object.assign(obf, genHeaders(false));
    obf.MTU = 1280;
    return obf;
  }

  obf.S3 = pad.S3;
  obf.S4 = pad.S4;
  Object.assign(obf, genHeaders(true));

  const maskType = opts?.maskType || 'quic_sni';
  if (maskType === 'sip') {
    obf.I1 = I1_SIP_INVITE;
    obf.I2 = I2_SIP_TRYING;
  } else if (maskType === 'dns_ru') {
    obf.I1 = generateDnsI1(opts?.sni || 'ya.ru').i1;
    obf.I2 = '';
  } else if (maskType === 'amnezia_dns') {
    obf.I1 = I1_AMNEZIA_DNS_DEFAULT;
    obf.I2 = '';
  } else {
    // По умолчанию: компактный RFC 9000 QUIC v1 Initial с российским доменом (ya.ru / vk.com / ozon.ru)
    const q = generateQuicI1(opts?.sni);
    obf.I1 = q.i1;
    obf.I2 = '';
  }
  obf.MTU = 1280;

  if (version === '3.0' || version === '3.1') {
    Object.assign(obf, randomAwg3Timers());
  }

  if (version === '3.1') {
    if (opts?.useHpk !== false) {
      obf.HeaderProtectionKey = crypto.randomBytes(32).toString('base64');
    }
    obf.RandomTrailers = 'on';
    obf.DisableCookies = 'on';
    obf.MTU = 1280;
  }
  return obf;
}

export const FIELDS = {
  common: ['Jc', 'Jmin', 'Jmax', 'S1', 'S2'],
  v2: ['S3', 'S4', 'I1', 'I2', 'I3', 'I4', 'I5'],
  v31: ['HeaderProtectionKey', 'ContentPaddingAddition', 'RekeyAfterTime', 'RekeyTimeout', 'RejectAfterTime', 'KeepaliveTimeout', 'MaxHandshakeAttempts']
};

export function validate(obf: Partial<ObfParams> & { version?: string }): string[] {
  const errors: string[] = [];
  const num = (v: unknown) => parseInt(String(v), 10);
  const Jc = num(obf.Jc), Jmin = num(obf.Jmin), Jmax = num(obf.Jmax);
  if (!(Jc >= 1 && Jc <= 128)) errors.push('Jc должен быть в диапазоне 1..128');
  if (!(Jmin >= 1 && Jmin < 1280)) errors.push('Jmin должен быть 1..1279');
  if (!(Jmax > Jmin && Jmax <= 1280)) errors.push('Jmax должен быть > Jmin и ≤ 1280');

  const s = (k: string): number | null => {
    const v = String((obf as Record<string, unknown>)[k] ?? '').trim();
    if (v === '') return null;
    if (!/^\d+$/.test(v)) { errors.push(`${k} должен быть числом`); return null; }
    return num(v);
  };
  const S1 = s('S1'), S2 = s('S2'), S3 = s('S3'), S4 = s('S4');
  if (S1 !== null && (S1 < 0 || S1 > 150)) errors.push('S1 должен быть 0..150 (лимит AmneziaVPN 5.1)');
  if (S2 !== null && (S2 < 0 || S2 > 150)) errors.push('S2 должен быть 0..150 (лимит AmneziaVPN 5.1)');
  if (S3 !== null && (S3 < 0 || S3 > 64)) errors.push('S3 должен быть 0..64 (лимит AmneziaVPN 5.1)');
  if (S4 !== null && (S4 < 0 || S4 > 150)) errors.push('S4 должен быть 0..150');

  const isV2Plus = obf.version !== '1.5' && (S3 !== null || S4 !== null);
  if (S1 !== null && S2 !== null) {
    if (hasPacketSizeCollision(S1, S2, S3 ?? 0, S4 ?? 0, isV2Plus)) {
      errors.push('Коллизия размеров пакетов AmneziaWG: значения 148+S1, 92+S2, 64+S3 и 32+S4 должны быть все разными');
    }
  }

  const parseH = (v: unknown): [number, number] | null => {
    const str = String(v ?? '').trim();
    if (/^\d+$/.test(str)) return [num(str), num(str)];
    const m = str.match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) return [num(m[1]), num(m[2])];
    return null;
  };
  const hs = ['H1', 'H2', 'H3', 'H4'].map((k) => ({ k, r: parseH((obf as Record<string, unknown>)[k]) }));
  hs.forEach(({ k, r }) => {
    if (!r) { errors.push(`${k}: укажите число или диапазон вида 1000000-1200000`); return; }
    if (r[0] < 5 || r[1] > 2147483647 || r[0] > r[1]) errors.push(`${k}: диапазон должен быть в 5..2147483647`);
  });
  for (let i = 0; i < hs.length; i++) {
    for (let j = i + 1; j < hs.length; j++) {
      const a = hs[i].r, b = hs[j].r;
      if (!a || !b) continue;
      if (!(a[1] + 1 < b[0] || b[1] + 1 < a[0])) {
        errors.push(`${hs[i].k} и ${hs[j].k} пересекаются — диапазоны H должны быть непересекающимися`);
      }
    }
  }

  const hasHP = String(obf.HeaderProtectionKey || '').trim() !== '';
  if (hasHP) {
    if (obf.version !== '3.1') errors.push('HeaderProtectionKey доступен только в AmneziaWG 3.1');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(String(obf.HeaderProtectionKey).trim()) ||
        Buffer.from(String(obf.HeaderProtectionKey).trim(), 'base64').length !== 32) {
      errors.push('HeaderProtectionKey должен быть 32-байтным ключом в base64');
    }
    ([['S1', S1], ['S2', S2], ['S3', S3], ['S4', S4]] as [string, number | null][]).forEach(([k, v]) => {
      if (v !== null && v < 12) errors.push(`При HeaderProtectionKey ${k} должен быть ≥ 12`);
      if (v === null && (k === 'S3' || k === 'S4')) errors.push(`При HeaderProtectionKey ${k} обязателен (≥ 12)`);
    });
  }
  return errors;
}

export function confLines(obf: ObfParams): string {
  const v = obf.version || '1.5';
  const lines = [
    `Jc = ${obf.Jc}`,
    `Jmin = ${obf.Jmin}`,
    `Jmax = ${obf.Jmax}`,
    `S1 = ${obf.S1}`,
    `S2 = ${obf.S2}`
  ];
  if (v !== '1.5') {
    if (String(obf.S3 ?? '').trim() !== '') lines.push(`S3 = ${obf.S3}`);
    if (String(obf.S4 ?? '').trim() !== '') lines.push(`S4 = ${obf.S4}`);
  }
  lines.push(`H1 = ${obf.H1}`, `H2 = ${obf.H2}`, `H3 = ${obf.H3}`, `H4 = ${obf.H4}`);
  if (v !== '1.5') {
    (['I1', 'I2', 'I3', 'I4', 'I5'] as const).forEach((k) => {
      if (String(obf[k] ?? '').trim() !== '') lines.push(`${k} = ${obf[k]}`);
    });
  }
  if (v === '3.0' || v === '3.1') {
    (['ContentPaddingAddition', 'RekeyAfterTime', 'RekeyTimeout', 'RejectAfterTime', 'KeepaliveTimeout', 'MaxHandshakeAttempts'] as const).forEach((k) => {
      if (String(obf[k] ?? '').trim() !== '') lines.push(`${k} = ${obf[k]}`);
    });
  }
  if (v === '3.1') {
    if (String(obf.HeaderProtectionKey ?? '').trim() !== '') lines.push(`HeaderProtectionKey = ${obf.HeaderProtectionKey}`);
    if (String(obf.RandomTrailers ?? '').trim().toLowerCase() === 'on' || String(obf.RandomTrailers ?? '').trim().toLowerCase() === 'true') {
      lines.push('RandomTrailers = on');
    }
    if (String(obf.DisableCookies ?? '').trim().toLowerCase() === 'on' || String(obf.DisableCookies ?? '').trim().toLowerCase() === 'true') {
      lines.push('DisableCookies = on');
    }
  }
  if (String(obf.extra ?? '').trim() !== '') lines.push(String(obf.extra).trim());
  return lines.join('\n');
}

export function mtu(obf: ObfParams): number {
  const v = Number(obf.MTU);
  return v > 0 ? v : 1280;
}
