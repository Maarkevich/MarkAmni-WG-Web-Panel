// ============================================
// routing.ts — маршрутизация: обход РФ (РФ напрямую, остальное в VPN — как в KotAWG),
// пресеты AllowedIPs и доменные правила Mihomo / KotAWG.
// ВАЖНО для AmneziaVPN 5.1.1.10 (localsocketcontroller.cpp:185):
//  - В режиме full используем ровно "0.0.0.0/0, ::/0" (совпадает с defaultAllowedIP в AmneziaVPN 5.1).
//  - В режимах ru / nolocal / ru_only передаём ТОЛЬКО IPv4-подсети (без IPv6!), так как в AmneziaVPN 5.1.1.10
//    для не-дефолтных списков захардкожен isIpv6=false.
//  - В режиме ru ("РФ напрямую, остальное в VPN") вычисляем компактное дополнение 0.0.0.0/0 \ (LAN ∪ RU_IPv4)
//    с умной агрегацией (~1030 CIDR, ~9 КБ в vpn://) и защитой зарубежных сетей (Meta Quest, Google, YouTube,
//    Cloudflare, ChatGPT, Discord, Steam, Telegram, AWS, DNS 1.1.1.1 / 8.8.8.8), чтобы конфиг мгновенно
//    вставлялся через буфер обмена и поднимался за <0.1 с на Android / Meta Quest 3 / Windows / iOS.
// ============================================
import fs from 'fs';
import path from 'path';
import https from 'https';
import type { Client, RoutingMode } from './types';
import { DATA_DIR, audit } from './store';

const RU_V4 = path.join(DATA_DIR, 'ru-ipv4.txt');
const RU_V6 = path.join(DATA_DIR, 'ru-ipv6.txt');

function findRuV4File(): string | null {
  const candidates = [
    RU_V4,
    path.join(process.cwd(), 'data', 'panel', 'ru-ipv4.txt'),
    path.join(process.cwd(), '..', '..', 'data', 'panel', 'ru-ipv4.txt')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const SOURCES_V4 = [
  'https://raw.githubusercontent.com/ipverse/ru/ip/aggregated/ru-aggregated.txt',
  'https://www.ipdeny.com/ipblocks/data/countries/ru.zone'
];
const SOURCES_V6 = [
  'https://raw.githubusercontent.com/ipverse/ru/ip6/aggregated/ru-aggregated-6.txt',
  'https://www.ipdeny.com/ipv6/ipaddresses/blocks/ru6.zone'
];

// Весь IPv4-интернет КРОМЕ локальных сетей RFC1918 (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16),
// loopback (127.0.0.0/8), link-local (169.254.0.0/16) и multicast (224.0.0.0/3).
// 100.64.0.0/10 сохранён (решение из KotAWG: для внутренней работы CGNAT/SmartDNS AmneziaVPN).
export const NOLOCAL = [
  '1.0.0.0/8', '2.0.0.0/7', '4.0.0.0/6', '8.0.0.0/7', '11.0.0.0/8', '12.0.0.0/6',
  '16.0.0.0/4', '32.0.0.0/3', '64.0.0.0/2', '128.0.0.0/3', '160.0.0.0/5', '168.0.0.0/8',
  '169.0.0.0/9', '169.128.0.0/10', '169.192.0.0/11', '169.224.0.0/12', '169.240.0.0/13',
  '169.248.0.0/14', '169.252.0.0/15', '169.255.0.0/16', '170.0.0.0/7', '172.0.0.0/12',
  '172.32.0.0/11', '172.64.0.0/10', '172.128.0.0/9', '173.0.0.0/8', '174.0.0.0/7',
  '176.0.0.0/4', '192.0.0.0/9', '192.128.0.0/11', '192.160.0.0/13', '192.169.0.0/16',
  '192.170.0.0/15', '192.172.0.0/14', '192.176.0.0/12', '192.192.0.0/10', '193.0.0.0/8',
  '194.0.0.0/7', '196.0.0.0/6', '200.0.0.0/5', '208.0.0.0/4'
];

// Защищённые зарубежные сети (DNS, Meta Quest/Oculus, Google/YouTube, Cloudflare/OpenAI/Discord,
// GitHub, Steam/Valve, Telegram, Fastly, AWS CloudFront), которые НИКОГДА не должны попадать в исключения РФ.
const PROTECTED_VPN_CIDRS = [
  // Публичные DNS для работы внутри туннеля без отравления провайдером
  '1.1.1.0/24', '1.0.0.0/24', '8.8.8.0/24', '8.8.4.0/24', '9.9.9.0/24', '208.67.222.0/24', '208.67.220.0/24',
  // Meta / Meta Quest 3 / Oculus / Instagram / Facebook / WhatsApp (AS32934)
  '31.13.24.0/21', '31.13.64.0/18', '45.64.40.0/22', '66.220.144.0/20', '69.63.176.0/20',
  '69.171.224.0/19', '74.119.76.0/22', '102.132.96.0/20', '129.134.0.0/17', '157.240.0.0/16',
  '163.70.128.0/17', '173.252.64.0/18', '179.60.192.0/22', '185.60.216.0/22', '185.89.216.0/22', '204.15.20.0/22',
  // Google / YouTube / Gemini (AS15169)
  '34.0.0.0/9', '35.184.0.0/13', '35.192.0.0/12', '35.208.0.0/12', '35.224.0.0/12', '35.240.0.0/13',
  '64.233.160.0/19', '66.102.0.0/20', '66.249.64.0/19', '72.14.192.0/18', '74.125.0.0/16',
  '108.177.0.0/17', '142.250.0.0/15', '172.217.0.0/16', '172.253.0.0/16', '173.194.0.0/16',
  '209.85.128.0/17', '216.58.192.0/19', '216.239.32.0/19',
  // Cloudflare / Discord / ChatGPT / OpenAI (AS13335)
  '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '104.16.0.0/12', '108.162.192.0/18',
  '131.0.72.0/22', '141.101.64.0/18', '162.158.0.0/15', '172.64.0.0/13', '173.245.48.0/20',
  '188.114.96.0/20', '190.93.240.0/20', '197.234.240.0/22', '198.41.128.0/17',
  // GitHub / Steam / Valve / Fastly / AWS CloudFront / Telegram
  '140.82.112.0/20', '151.101.0.0/16', '155.133.224.0/19', '162.254.192.0/21', '185.25.180.0/22',
  '13.32.0.0/15', '13.224.0.0/14', '52.84.0.0/15', '54.230.0.0/16', '99.84.0.0/16', '99.86.0.0/16',
  '91.108.4.0/22', '91.108.8.0/22', '91.108.12.0/22', '91.108.16.0/22', '91.108.56.0/22', '149.154.160.0/20'
];

const LOCAL_EXCLUDED_CIDRS = [
  '0.0.0.0/8', '10.0.0.0/8', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.168.0.0/16', '224.0.0.0/3'
];

// Домены из KotAWG (presets.py) для генерации Mihomo / Clash.Meta конфига умной маршрутизации
export const KOTAWG_RU_DIRECT_SUFFIXES = [
  'ru', 'su', 'xn--p1ai', 'xn--p1acf', 'xn--80adxhks',
  'gosuslugi.ru', 'nalog.gov.ru', 'mos.ru', 'esia.gosuslugi.ru',
  'sberbank.ru', 'sber.ru', 'tbank.ru', 'tinkoff.ru', 'alfabank.ru', 'vtb.ru', 'gazprombank.ru', 'raiffeisen.ru',
  'ozon.ru', 'wildberries.ru', 'yandex.ru', 'ya.ru', 'vk.com', 'vk.me', 'mail.ru', 'avito.ru', 'kinopoisk.ru', '2gis.ru'
];

export const KOTAWG_AI_VPN_SUFFIXES = [
  'google.com', 'google.ru', 'googleapis.com', 'gstatic.com', 'googleusercontent.com', 'googlevideo.com',
  'youtube.com', 'youtu.be', 'ggpht.com', 'gvt1.com', 'gvt2.com', '1e100.net', 'withgoogle.com',
  'deepmind.com', 'deepmind.google', 'labs.google', 'notebooklm.google', 'notebooklm.google.com',
  'ai.google.dev', 'gemini.google.com', 'aistudio.google.com', 'generativelanguage.googleapis.com',
  'openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com', 'sora.com', 'auth0.com',
  'anthropic.com', 'claude.ai', 'claude.com', 'claudeusercontent.com',
  'perplexity.ai', 'midjourney.com', 'x.ai', 'grok.com', 'copilot.microsoft.com', 'cursor.sh', 'cursor.com',
  'poe.com', 'elevenlabs.io', 'suno.com', 'suno.ai', 'runwayml.com', 'huggingface.co',
  'instagram.com', 'cdninstagram.com', 'facebook.com', 'fbcdn.net', 'twitter.com', 'x.com', 'twimg.com',
  'discord.com', 'discordapp.com', 'discord.gg', 'rutracker.org',
  'meta.com', 'oculus.com', 'oculuscdn.com', 'facebook.net', 'fb.com',
  'dnsleaktest.com', 'ipleak.net', 'browserleaks.com', 'whoer.net'
];

export const KOTAWG_DOH_BLOCK_DOMAINS = [
  'dns.google', 'dns.google.com', 'cloudflare-dns.com', 'chrome.cloudflare-dns.com',
  'mozilla.cloudflare-dns.com', 'one.one.one.one', 'dns.quad9.net', 'doh.opendns.com',
  'dns.adguard-dns.com', 'dns.adguard.com', 'dns.yandex.ru', 'common.dot.dns.yandex.net', 'dns.nextdns.io'
];

export const MODES: Record<RoutingMode, { title: string; desc: string }> = {
  full: {
    title: 'Полный туннель',
    desc: 'Весь трафик идёт через VPN (0.0.0.0/0, ::/0) — универсальный режим, помещается в QR-код'
  },
  ru: {
    title: 'РФ напрямую, остальное в VPN (как в KotAWG)',
    desc: 'Российские сайты, банки, Госуслуги и домашняя сеть (192.168.x.x) идут НАПРЯМУЮ без VPN, а зарубежные сайты, игры, Meta Quest, YouTube и ИИ — через VPN'
  },
  nolocal: {
    title: 'Весь трафик в VPN, кроме локальной сети',
    desc: 'Весь интернет (включая РФ) идёт через VPN, а домашняя Wi-Fi сеть и локальные ПК остаются напрямую'
  },
  ru_only: {
    title: 'Только РФ через VPN (из-за рубежа)',
    desc: 'Обратный режим для поездок за границу, если сам VPS находится в России: через VPN идут только подсети РФ'
  },
  custom: {
    title: 'Свой список AllowedIPs',
    desc: 'Подсети AllowedIPs задаются вручную для конкретного клиента'
  }
};

// ---------- Математика IPv4-интервалов для вычисления дополнения 0.0.0.0/0 \ (LAN ∪ RU) ----------
function ipToInt(ip: string): number {
  const p = ip.split('.').map(Number);
  return (((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0);
}

function intToIp(n: number): string {
  return `${(n >>> 24) & 255}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

function parseCidrRange(cidr: string): [number, number, number] | null {
  const [ip, bStr] = cidr.trim().split('/');
  if (!ip || bStr === undefined || ip.includes(':')) return null;
  const b = Number(bStr);
  if (Number.isNaN(b) || b < 0 || b > 32) return null;
  const n = ipToInt(ip);
  const mask = b === 0 ? 0 : ((0xffffffff << (32 - b)) >>> 0);
  const s = (n & mask) >>> 0;
  const e = (s + (b === 0 ? 0xffffffff : (((1 << (32 - b)) >>> 0) - 1))) >>> 0;
  return [s, e, b];
}

function rangeToCidrs(start: number, end: number, out: string[]) {
  let cur = start >>> 0;
  while (cur <= end) {
    let maxBits = 32;
    while (maxBits > 0) {
      const nb = maxBits - 1;
      const bs = nb === 0 ? 4294967296 : Math.pow(2, 32 - nb);
      if (cur % bs !== 0 || cur + bs - 1 > end) break;
      maxBits = nb;
    }
    out.push(`${intToIp(cur)}/${maxBits}`);
    const step = maxBits === 0 ? 4294967296 : Math.pow(2, 32 - maxBits);
    if (cur + step > 0xffffffff) break;
    cur = (cur + step) >>> 0;
  }
}

const gCache = globalThis as unknown as {
  __awgRuBypassCache?: { file: string; mtimeMs: number; allowedStr: string; count: number };
};

export function buildRuBypassAllowedIps(): string {
  const file = findRuV4File();
  if (!file) return NOLOCAL.join(', ');
  try {
    const st = fs.statSync(file);
    if (gCache.__awgRuBypassCache && gCache.__awgRuBypassCache.file === file && gCache.__awgRuBypassCache.mtimeMs === st.mtimeMs) {
      return gCache.__awgRuBypassCache.allowedStr;
    }

    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((x) => x && !x.includes(':'));
    if (!lines.length) return NOLOCAL.join(', ');

    const protectedRanges = PROTECTED_VPN_CIDRS.map(parseCidrRange).filter((x): x is [number, number, number] => !!x);
    const overlapsProtected = (s: number, e: number) => {
      for (const [ps, pe] of protectedRanges) {
        if (s <= pe && e >= ps) return true;
      }
      return false;
    };

    const aggRanges: [number, number][] = LOCAL_EXCLUDED_CIDRS
      .map(parseCidrRange)
      .filter((x): x is [number, number, number] => !!x)
      .map(([s, e]) => [s, e]);

    const aggBits = 14;
    const mask14 = (0xffffffff << (32 - aggBits)) >>> 0;
    const size14 = (1 << (32 - aggBits)) >>> 0;
    const mask16 = 0xffff0000 >>> 0;

    for (const l of lines) {
      const parsed = parseCidrRange(l);
      if (!parsed) continue;
      const [s, e, b] = parsed;
      if (overlapsProtected(s, e)) continue;
      if (b <= aggBits) {
        aggRanges.push([s, e]);
        continue;
      }
      const s14 = (s & mask14) >>> 0;
      const e14 = (s14 + size14 - 1) >>> 0;
      if (!overlapsProtected(s14, e14)) {
        aggRanges.push([s14, e14]);
      } else {
        const s16 = (s & mask16) >>> 0;
        const e16 = (s16 + 0xffff) >>> 0;
        if (b > 16 && !overlapsProtected(s16, e16)) aggRanges.push([s16, e16]);
        else aggRanges.push([s, e]);
      }
    }

    aggRanges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged: [number, number][] = [];
    for (const r of aggRanges) {
      if (!merged.length || r[0] > merged[merged.length - 1][1] + 1) merged.push([r[0], r[1]]);
      else if (r[1] > merged[merged.length - 1][1]) merged[merged.length - 1][1] = r[1];
    }

    const allowed: string[] = [];
    let cur = 0;
    for (const [s, e] of merged) {
      if (s > cur) rangeToCidrs(cur, s - 1, allowed);
      if (e === 0xffffffff) { cur = 0x100000000; break; }
      cur = e + 1;
    }
    if (cur <= 0xffffffff) rangeToCidrs(cur, 0xffffffff, allowed);

    const allowedStr = allowed.length ? allowed.join(', ') : NOLOCAL.join(', ');
    gCache.__awgRuBypassCache = { file, mtimeMs: st.mtimeMs, allowedStr, count: allowed.length };
    return allowedStr;
  } catch {
    return NOLOCAL.join(', ');
  }
}

function fetchText(url: string, redirects = 3): Promise<string> {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'AmneziaWG-Panel/3.1' }, timeout: 25000 }, (res) => {
      if (res.statusCode! >= 300 && res.statusCode! < 400 && res.headers.location && redirects > 0) {
        res.resume();
        return resolve(fetchText(res.headers.location, redirects - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(data));
    }).on('error', reject).on('timeout', function (this: https.ClientRequest) { this.destroy(new Error('timeout')); });
  });
}

function sanitizeList(text: string): string[] {
  return text.split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && (l.includes('/') || /^[0-9.]+$/.test(l)))
    .map((l) => (l.includes('/') ? l : (l.includes(':') ? l + '/128' : l + '/32')));
}

export async function updateRuList(): Promise<{ v4: number; v6?: number }> {
  const results: { v4: number; v6?: number } = { v4: 0 };
  for (const [key, sources, file] of [['v4', SOURCES_V4, RU_V4], ['v6', SOURCES_V6, RU_V6]] as const) {
    let ok = false, lastErr: Error | null = null;
    for (const url of sources) {
      try {
        const text = await fetchText(url);
        const lines = sanitizeList(text);
        if (lines.length < 50) throw new Error('список слишком мал: ' + lines.length);
        fs.writeFileSync(file, lines.join('\n'));
        if (key === 'v4') results.v4 = lines.length; else results.v6 = lines.length;
        ok = true;
        break;
      } catch (e) {
        lastErr = e as Error;
      }
    }
    if (!ok && key === 'v4') throw lastErr || new Error('Не удалось скачать список RU IPv4');
  }
  gCache.__awgRuBypassCache = undefined;
  audit('routing.ru_update', 'system', `IPv4: ${results.v4}, IPv6: ${results.v6 || 0}`);
  return results;
}

export function ruInfo(): { exists: boolean; count: number; bypassCount: number; updatedAt: string | null } {
  const info = { exists: false, count: 0, bypassCount: 0, updatedAt: null as string | null };
  try {
    const file = findRuV4File();
    if (file) {
      const st = fs.statSync(file);
      const v4 = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).length;
      buildRuBypassAllowedIps();
      info.exists = true;
      info.count = v4;
      info.bypassCount = gCache.__awgRuBypassCache?.count || 0;
      info.updatedAt = st.mtime.toISOString();
    }
  } catch { /* noop */ }
  return info;
}

// Возвращает строку AllowedIPs для режима клиента
export function resolveAllowedIps(client: Client): string {
  const mode = client.mode || 'full';
  if (mode === 'full') return '0.0.0.0/0, ::/0';
  if (mode === 'nolocal') return NOLOCAL.join(', ');
  // Режим ru: Россия и домашняя сеть — НАПРЯМУЮ без VPN, весь остальной мир — через VPN (как в KotAWG)
  if (mode === 'ru') return buildRuBypassAllowedIps();
  // Обратный режим ru_only: только российские IP через VPN (для поездок за границу при сервере в РФ)
  if (mode === 'ru_only') {
    const file = findRuV4File();
    if (file) {
      try {
        const list = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((x) => x && !x.includes(':'));
        if (list.length) return list.join(', ');
      } catch { /* noop */ }
    }
    return '0.0.0.0/0, ::/0';
  }
  return client.allowedIps || '0.0.0.0/0, ::/0';
}
