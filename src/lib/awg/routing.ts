// ============================================
// routing.ts — маршрутизация: geoip:ru список, пресеты AllowedIPs и правила из KotAWG
// ВАЖНО для AmneziaVPN 5.1.1.10 (localsocketcontroller.cpp:185):
//  - В режиме full используем ровно "0.0.0.0/0, ::/0" (совпадает с defaultAllowedIP в AmneziaVPN 5.1,
//    включает встроенное раздельное туннелирование приложения и защиту от IPv6-утечек).
//  - В кастомных режимах (nolocal / ru) передаём ТОЛЬКО IPv4-подсети (без IPv6!), так как в AmneziaVPN 5.1.1.10
//    для не-дефолтных списков захардкожен isIpv6=false.
//  - Как в KotAWG (presets.py), диапазон 100.64.0.0/10 НЕ исключаем из NOLOCAL, чтобы не ломать SmartDNS.
// ============================================
import fs from 'fs';
import path from 'path';
import https from 'https';
import type { Client, RoutingMode } from './types';
import { DATA_DIR, audit } from './store';

const RU_V4 = path.join(DATA_DIR, 'ru-ipv4.txt');
const RU_V6 = path.join(DATA_DIR, 'ru-ipv6.txt');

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

// Домены из KotAWG (presets.py) для генерации Mihomo / Clash.Meta конфига умной маршрутизации (RU мимо VPN, ИИ/Google/YouTube через VPN)
export const KOTAWG_RU_DIRECT_SUFFIXES = [
  'ru', 'su', 'xn--p1ai', 'xn--p1acf', 'xn--80adxhks',
  'gosuslugi.ru', 'nalog.gov.ru', 'mos.ru', 'esia.gosuslugi.ru',
  'sberbank.ru', 'sber.ru', 'tbank.ru', 'tinkoff.ru', 'alfabank.ru', 'vtb.ru', 'gazprombank.ru', 'raiffeisen.ru',
  'ozon.ru', 'wildberries.ru', 'yandex.ru', 'ya.ru', 'vk.com', 'vk.me', 'mail.ru', 'avito.ru', 'kinopoisk.ru', '2gis.ru'
];

export const KOTAWG_AI_VPN_SUFFIXES = [
  // Google, Gemini, YouTube (включая google.ru ПЕРЕД правилом .ru, чтобы не было утечек!)
  'google.com', 'google.ru', 'googleapis.com', 'gstatic.com', 'googleusercontent.com', 'googlevideo.com',
  'youtube.com', 'youtu.be', 'ggpht.com', 'gvt1.com', 'gvt2.com', '1e100.net', 'withgoogle.com',
  'deepmind.com', 'deepmind.google', 'labs.google', 'notebooklm.google', 'notebooklm.google.com',
  'ai.google.dev', 'gemini.google.com', 'aistudio.google.com', 'generativelanguage.googleapis.com',
  // OpenAI / ChatGPT / Sora
  'openai.com', 'chatgpt.com', 'oaistatic.com', 'oaiusercontent.com', 'sora.com', 'auth0.com',
  // Anthropic / Claude
  'anthropic.com', 'claude.ai', 'claude.com', 'claudeusercontent.com',
  // Другие ИИ и популярные заблокированные сервисы
  'perplexity.ai', 'midjourney.com', 'x.ai', 'grok.com', 'copilot.microsoft.com', 'cursor.sh', 'cursor.com',
  'poe.com', 'elevenlabs.io', 'suno.com', 'suno.ai', 'runwayml.com', 'huggingface.co',
  'instagram.com', 'cdninstagram.com', 'facebook.com', 'fbcdn.net', 'twitter.com', 'x.com', 'twimg.com',
  'discord.com', 'discordapp.com', 'discord.gg', 'rutracker.org',
  'dnsleaktest.com', 'ipleak.net', 'browserleaks.com', 'whoer.net'
];

export const KOTAWG_DOH_BLOCK_DOMAINS = [
  'dns.google', 'dns.google.com', 'cloudflare-dns.com', 'chrome.cloudflare-dns.com',
  'mozilla.cloudflare-dns.com', 'one.one.one.one', 'dns.quad9.net', 'doh.opendns.com',
  'dns.adguard-dns.com', 'dns.adguard.com', 'dns.yandex.ru', 'common.dot.dns.yandex.net', 'dns.nextdns.io'
];

export const MODES: Record<RoutingMode, { title: string; desc: string }> = {
  full: { title: 'Полный туннель', desc: 'Весь трафик через VPN (0.0.0.0/0, ::/0) — рекомендуется для AmneziaVPN 5.1 и связки с KotAWG' },
  ru: { title: 'Только Россия (geoip:ru)', desc: 'Через VPN идут только IPv4-адреса РФ — для доступа к банкам/Госуслугам из-за рубежа' },
  nolocal: { title: 'Без домашней сети', desc: 'Весь IPv4-трафик через VPN, кроме локальной сети дома/офиса (совместимо с AmneziaVPN 5.1)' },
  custom: { title: 'Свой список', desc: 'AllowedIPs задаются вручную для каждого клиента' }
};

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
  audit('routing.ru_update', 'system', `IPv4: ${results.v4}, IPv6: ${results.v6 || 0}`);
  return results;
}

export function ruInfo(): { exists: boolean; count: number; updatedAt: string | null } {
  const info = { exists: false, count: 0, updatedAt: null as string | null };
  try {
    if (fs.existsSync(RU_V4)) {
      const st = fs.statSync(RU_V4);
      const v4 = fs.readFileSync(RU_V4, 'utf8').split('\n').filter(Boolean).length;
      info.exists = true;
      info.count = v4;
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
  if (mode === 'ru') {
    const list: string[] = [];
    try {
      // Только IPv4 для совместимости с AmneziaVPN 5.1.1.10 (где в кастомных AllowedIPs isIpv6=false)
      if (fs.existsSync(RU_V4)) list.push(...fs.readFileSync(RU_V4, 'utf8').split('\n').filter((x) => x && !x.includes(':')));
    } catch { /* noop */ }
    if (!list.length) return '0.0.0.0/0, ::/0';
    return list.join(', ');
  }
  return client.allowedIps || '0.0.0.0/0, ::/0';
}
