// ============================================
// telegram.ts — полноценный бот управления панелью и VPS через Telegram
// Реализован на чистом fetch (long polling getUpdates) — без telegraf.
// Команды:
//   /menu, /help, /status, /metrics, /load, /traffic, /ports,
//   /peers, /peer, /add, /key, /on, /off, /del, /limit, /expire,
//   /obf, /apply, /restart, /logs, /backup
// ============================================
import crypto from 'crypto';
import { execFile } from 'child_process';
import QRCode from 'qrcode';
import * as store from './store';
import { generateKeypair } from './keys';
import * as awgctl from './awgctl';
import * as conf from './conf';
import * as obf from './obfuscation';
import { generateQuicI1, generateDnsI1, I1_SIP_INVITE, I2_SIP_TRYING, I1_AMNEZIA_DNS_DEFAULT } from './quic';
import { scanPorts } from './ports';
import { bytes } from './format';
import { snapshot } from './telemetry';
import type { AwgVersion, Client, RoutingMode } from './types';

const API = 'https://api.telegram.org';

interface TgUser {
  id: number | string;
  first_name?: string;
  username?: string;
}

interface TgUpdate {
  update_id: number;
  message?: {
    chat: { id: number | string };
    from?: TgUser;
    text?: string;
  };
  callback_query?: {
    id: string;
    from: TgUser;
    data?: string;
    message?: { chat: { id: number | string }; message_id: number };
  };
}

const g = globalThis as unknown as {
  __awgTgState?: { running: boolean; offset: number; controller?: AbortController; boundChatId?: string | number };
};

function state() {
  if (!g.__awgTgState) g.__awgTgState = { running: false, offset: 0 };
  return g.__awgTgState;
}

let linkCode: string | null = null;

const BOT_COMMANDS = [
  { command: 'menu', description: 'Интерактивное меню управления' },
  { command: 'status', description: 'Статус сервера и AWG' },
  { command: 'metrics', description: 'Подробные метрики (CPU/RAM/Диск/Сеть)' },
  { command: 'load', description: 'Нагрузка и топ процессов' },
  { command: 'traffic', description: 'Отчёт по трафику (7 дней + топ клиентов)' },
  { command: 'ports', description: 'Сканер портов сервера (занятые/свободные)' },
  { command: 'peers', description: 'Список всех VPN клиентов' },
  { command: 'peer', description: 'Инфо о клиенте (/peer Имя)' },
  { command: 'add', description: 'Создать клиента (/add Имя [full|ru|nolocal])' },
  { command: 'key', description: 'Получить .conf, QR и vpn:// (/key Имя)' },
  { command: 'clash', description: 'Профиль KotAWG/Mihomo RU+AI (/clash Имя)' },
  { command: 'on', description: 'Включить клиента (/on Имя)' },
  { command: 'off', description: 'Отключить клиента (/off Имя)' },
  { command: 'del', description: 'Удалить клиента (/del Имя)' },
  { command: 'limit', description: 'Лимит трафика ГБ (/limit Имя 50)' },
  { command: 'expire', description: 'Срок действия дней (/expire Имя 30)' },
  { command: 'obf', description: 'Обфускация AWG (/obf [quic|sip|2.0|1.5])' },
  { command: 'apply', description: 'Применить серверный конфиг AWG' },
  { command: 'restart', description: 'Перезапустить интерфейс AWG' },
  { command: 'logs', description: 'Журнал событий (/logs [N])' },
  { command: 'backup', description: 'Скачать бэкап базы панели (db.json)' },
  { command: 'help', description: 'Справка по всем командам' }
];

const HELP = [
  '*🛡️ MarkAmni AmneziaWG Bot*',
  '',
  '*📊 Мониторинг и сервер:*',
  '/menu — интерактивное меню с кнопками',
  '/status — сводка состояния AWG и VPS',
  '/metrics — подробные метрики CPU, RAM, Диск, Сеть',
  '/load — Load Average и топ процессов по CPU/RAM',
  '/traffic — трафик за 7 дней и топ клиентов',
  '/ports — сканер занятых, открытых и закрытых портов',
  '/logs [N] — последние N событий журнала (по умолч. 10)',
  '/backup — скачать резервную копию базы (db.json)',
  '',
  '*👥 Управление клиентами:*',
  '/peers — список всех клиентов',
  '/peer Имя — подробная карточка клиента',
  '/add Имя [full|ru|nolocal] — создать клиента + конфиг/QR',
  '/key Имя — выслать .conf, QR и vpn:// клиента (AmneziaVPN 5.1)',
  '/clash Имя — выслать YAML-профиль Mihomo/Clash (умный роутинг KotAWG RU+AI)',
  '/on Имя | /off Имя — включить / отключить клиента',
  '/del Имя — удалить клиента',
  '/limit Имя ГБ — лимит трафика (0 = безлимит)',
  '/expire Имя ДНЕЙ — срок действия (0 = бессрочно)',
  '',
  '*⚙️ Управление AWG:*',
  '/obf — текущие параметры маскировки',
  '/obf quic [домен] — новый QUIC v1 SNI пакет (I1)',
  '/obf sip — маскировка SIP INVITE/Trying (I1+I2)',
  '/obf 2.0 | 1.5 | 3.1 — переключить версию AWG',
  '/apply — применить конфиг на сервере',
  '/restart — перезапустить интерфейс AWG'
].join('\n');

const MAIN_MENU_KB = {
  inline_keyboard: [
    [
      { text: '📡 Статус', callback_data: 'cmd:status' },
      { text: '📊 Метрики', callback_data: 'cmd:metrics' },
      { text: '🔥 Нагрузка', callback_data: 'cmd:load' }
    ],
    [
      { text: '👥 Клиенты', callback_data: 'cmd:peers' },
      { text: '📈 Трафик', callback_data: 'cmd:traffic' },
      { text: '🔌 Порты', callback_data: 'cmd:ports' }
    ],
    [
      { text: '🛡 Обфускация', callback_data: 'cmd:obf' },
      { text: '🔄 Рестарт AWG', callback_data: 'cmd:restart' },
      { text: '✅ Применить', callback_data: 'cmd:apply' }
    ],
    [
      { text: '📜 Логи', callback_data: 'cmd:logs' },
      { text: '💾 Бэкап', callback_data: 'cmd:backup' },
      { text: '❓ Справка', callback_data: 'cmd:help' }
    ]
  ]
};

function tg() { return store.get().settings.telegram; }

function sh(bin: string, args: string[], timeout = 6000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 1024 * 128 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout.toString());
    });
  });
}

function bar(pct: number, width = 10): string {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((clamped / 100) * width);
  return '█'.repeat(filled) + '░'.repeat(width - filled) + ` ${clamped}%`;
}

function fmtUptime(sec: number): string {
  sec = Math.floor(sec || 0);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} дн. ${h} ч. ${m} мин.`;
  if (h > 0) return `${h} ч. ${m} мин.`;
  return `${m} мин.`;
}

function fmtSpeed(bps: number): string {
  const v = bytes(bps);
  return v === '0 Б' ? '0 Б/с' : v + '/с';
}

async function call(method: string, body?: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const token = tg().token;
  if (!token) return null;
  try {
    const res = await fetch(`${API}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(35000)
    });
    const json = (await res.json()) as { ok: boolean; result?: unknown; description?: string };
    if (!json.ok) throw new Error(json.description || 'telegram api error');
    return json.result as Record<string, unknown>;
  } catch (e) {
    console.error(`[telegram] ${method}:`, (e as Error).message);
    return null;
  }
}

async function sendMessage(
  chatId: string | number,
  text: string,
  opts?: { parseMode?: string; replyMarkup?: Record<string, unknown> }
) {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: text.slice(0, 4000)
  };
  if (opts?.parseMode !== '') payload.parse_mode = opts?.parseMode || 'Markdown';
  if (opts?.replyMarkup) payload.reply_markup = opts.replyMarkup;
  await call('sendMessage', payload);
}

async function isBound(id: string | number | undefined): Promise<boolean> {
  if (id === undefined) return false;
  return tg().bound.some((u) => String(u.id) === String(id));
}

async function guardId(userId: string | number | undefined, chatId: string | number): Promise<boolean> {
  if (!(await isBound(userId ?? chatId))) {
    await sendMessage(chatId, '🔒 Отправьте /start КОД (код привязки — в веб-панели, раздел Telegram)');
    return false;
  }
  return true;
}

function findPeer(name: string): Client | null {
  if (!name) return null;
  const db = store.get();
  return db.clients.find((c) => c.name.toLowerCase() === name.toLowerCase()) || null;
}

// Создание пира (общая логика с API)
export async function createPeer(
  name: string,
  actor: string,
  mode?: RoutingMode
): Promise<{ client?: Client; error?: string }> {
  const db = store.get();
  const octet = conf.nextIp(db);
  if (!octet) return { error: 'Подсеть заполнена (254 клиента)' };
  const kp = await generateKeypair();
  const client: Client = {
    id: crypto.randomUUID(),
    name,
    comment: actor === 'telegram' ? 'Создан через Telegram-бота' : '',
    ip: `${conf.ipPrefix(db.settings.server.subnet)}.${octet}/32`,
    mode: mode || db.settings.server.defaultRouting || 'full',
    allowedIps: '',
    privateKey: kp.privateKey,
    publicKey: kp.publicKey,
    presharedKey: kp.presharedKey,
    enabled: true,
    trafficLimitGb: 0,
    expiresAt: '',
    createdAt: new Date().toISOString(),
    usage: { rx: 0, tx: 0, online: false, lastHandshake: '—' }
  };
  db.clients.push(client);
  store.save();
  store.audit('client.create', actor === 'telegram' ? 'telegram' : actor, name);
  await awgctl.syncPeers();
  notify(db.settings.telegram.notify.created, `🆕 Создан клиент *${name}* (${client.ip})`);
  return { client };
}

async function sendClientConfig(chatId: string | number, client: Client) {
  const db = store.get();
  const text = conf.buildClientConf(db, client);
  const vpn = conf.buildVpnLink(db, client);
  await sendDocumentRaw(chatId, Buffer.from(text, 'utf8'), `${client.name}.conf`, `Конфиг AmneziaWG (${db.settings.server.obf.version}) для ${client.name}`);
  try {
    const qr = await QRCode.toBuffer(vpn, { errorCorrectionLevel: 'L', margin: 1, width: 520 });
    await sendPhotoRaw(chatId, qr, 'QR-код для AmneziaVPN 5.1.1.10+ (vpn://)');
  } catch {
    try {
      const qr = await QRCode.toBuffer(text, { errorCorrectionLevel: 'L', margin: 1, width: 520 });
      await sendPhotoRaw(chatId, qr, 'QR-код (.conf) для AmneziaWG');
    } catch { /* слишком большой конфиг при geoip:ru */ }
  }
  // Отправляем полную ссылку vpn:// без обрезки и без поломки спецсимволов Markdown
  if (vpn.length <= 3900) {
    await sendMessage(chatId, `🔑 Ключ для вставки в AmneziaVPN 5.1.1.10:\n\n${vpn}`, { parseMode: '' });
  } else {
    await sendDocumentRaw(chatId, Buffer.from(vpn, 'utf8'), `${client.name}.vpn`, 'Файл ключа vpn:// для AmneziaVPN 5.1');
  }
}

async function sendDocumentRaw(chatId: string | number, buf: Buffer, filename: string, caption: string) {
  const token = tg().token;
  if (!token) return;
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', caption);
    fd.append('document', new Blob([new Uint8Array(buf)]), filename);
    await fetch(`${API}/bot${token}/sendDocument`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) });
  } catch (e) {
    console.error('[telegram] sendDocument:', (e as Error).message);
  }
}

async function sendPhotoRaw(chatId: string | number, buf: Buffer, caption: string) {
  const token = tg().token;
  if (!token) return;
  try {
    const fd = new FormData();
    fd.append('chat_id', String(chatId));
    fd.append('caption', caption);
    fd.append('photo', new Blob([new Uint8Array(buf)]), 'qr.png');
    await fetch(`${API}/bot${token}/sendPhoto`, { method: 'POST', body: fd, signal: AbortSignal.timeout(30000) });
  } catch (e) {
    console.error('[telegram] sendPhoto:', (e as Error).message);
  }
}

// ---------- Форматирование отчётов ----------
function buildStatusText(): string {
  const db = store.get();
  const online = db.clients.filter((c) => c.enabled && c.usage?.online).length;
  const enabled = db.clients.filter((c) => c.enabled).length;
  const r = awgctl.runtime;
  const t = snapshot();
  const ramPct = t.ramTotal ? Math.round((t.ramUsed / t.ramTotal) * 100) : 0;
  const diskPct = t.diskTotal ? Math.round((t.diskUsed / t.diskTotal) * 100) : 0;
  return [
    '*📡 Состояние сервера AmneziaWG*',
    `Интерфейс: ${r.ifaceUp ? '🟢 `' + db.settings.server.iface + '` активен' : '🔴 `' + db.settings.server.iface + '` остановлен'}`,
    `Endpoint: \`${db.settings.server.endpoint || 'не задан'}:${db.settings.server.port}\` (UDP)`,
    `Протокол: *AWG ${db.settings.server.obf.version}* | MTU: ${obf.mtu(db.settings.server.obf)}`,
    `WAN: \`${db.settings.server.wanIface}\` | Uptime: ${fmtUptime(t.uptime)}`,
    '',
    `👥 Клиенты: *${online}* онлайн / *${enabled}* вкл. / *${db.clients.length}* всего`,
    `🚀 Скорость AWG: ↓ ${fmtSpeed(t.net?.awgRxSec || 0)} | ↑ ${fmtSpeed(t.net?.awgTxSec || 0)}`,
    `📦 Трафик AWG: ↓ ${bytes(t.net?.awgTotalRx || 0)} | ↑ ${bytes(t.net?.awgTotalTx || 0)}`,
    '',
    `🖥 CPU: \`${bar(t.cpu || 0)}\``,
    `🧠 RAM: \`${bar(ramPct)}\` (${bytes(t.ramUsed)} / ${bytes(t.ramTotal)})`,
    `💾 Диск: \`${bar(diskPct)}\` (${bytes(t.diskUsed)} / ${bytes(t.diskTotal)})`
  ].join('\n');
}

function buildMetricsText(): string {
  const db = store.get();
  const t = snapshot();
  const ramPct = t.ramTotal ? (t.ramUsed / t.ramTotal) * 100 : 0;
  const diskPct = t.diskTotal ? (t.diskUsed / t.diskTotal) * 100 : 0;
  const todayKey = new Date().toISOString().slice(0, 10);
  const today = db.traffic[todayKey] || { rx: 0, tx: 0 };

  return [
    '*📊 Подробные метрики сервера*',
    `ОС: \`${t.platform}\``,
    `CPU: ${t.cpuModel || 'N/A'} (${t.cpuCores} ядер)`,
    `Аптайм: ${fmtUptime(t.uptime)}`,
    '',
    `*Загрузка ресурсов:*`,
    `CPU:  \`${bar(t.cpu)}\``,
    `RAM:  \`${bar(ramPct)}\``,
    `      ${bytes(t.ramUsed)} занято / ${bytes(t.ramTotal - t.ramUsed)} свободно из ${bytes(t.ramTotal)}`,
    `Диск: \`${bar(diskPct)}\``,
    `      ${bytes(t.diskUsed)} занято / ${bytes(t.diskTotal - t.diskUsed)} свободно из ${bytes(t.diskTotal)}`,
    `Load Avg (1/5/15m): \`${(t.load || []).join(' / ')}\``,
    '',
    `*Сеть (реальное время):*`,
    `WAN: ↓ ${fmtSpeed(t.net.rxSec)} | ↑ ${fmtSpeed(t.net.txSec)}`,
    `AWG: ↓ ${fmtSpeed(t.net.awgRxSec)} | ↑ ${fmtSpeed(t.net.awgTxSec)}`,
    '',
    `*Трафик:*`,
    `Сегодня (AWG): ↓ ${bytes(today.rx)} | ↑ ${bytes(today.tx)}`,
    `Всего (AWG):   ↓ ${bytes(t.net.awgTotalRx)} | ↑ ${bytes(t.net.awgTotalTx)}`,
    `Всего (WAN):   ↓ ${bytes(t.net.totalRx)} | ↑ ${bytes(t.net.totalTx)}`
  ].join('\n');
}

async function buildLoadText(): Promise<string> {
  const t = snapshot();
  const db = store.get();
  let topProc = '_недоступно на этой платформе_';
  try {
    const out = await sh('ps', ['-eo', 'comm,%cpu,%mem', '--sort=-%cpu']);
    const rows = out.trim().split('\n').slice(1, 8).map((l) => l.trim());
    if (rows.length) {
      topProc = '```\n' + rows.join('\n') + '\n```';
    }
  } catch { /* fallback */ }

  const topPeers = [...db.clients]
    .sort((a, b) => ((b.usage?.rx || 0) + (b.usage?.tx || 0)) - ((a.usage?.rx || 0) + (a.usage?.tx || 0)))
    .slice(0, 5);

  const peersBlock = topPeers.length
    ? topPeers.map((c, i) => `${i + 1}. ${c.usage?.online ? '🟢' : '⚪️'} *${c.name}* — ↓ ${bytes(c.usage?.rx || 0)} ↑ ${bytes(c.usage?.tx || 0)}`).join('\n')
    : '_клиентов нет_';

  return [
    '*🔥 Нагрузка на сервер*',
    `Load Average: \`${(t.load || []).join(' | ')}\` (${t.cpuCores} ядер)`,
    `CPU: \`${bar(t.cpu)}\` | RAM: \`${bar(t.ramTotal ? (t.ramUsed / t.ramTotal) * 100 : 0)}\``,
    '',
    '*Топ процессов (CPU% / MEM%):*',
    topProc,
    '*Топ клиентов по трафику:*',
    peersBlock
  ].join('\n');
}

function buildTrafficText(): string {
  const db = store.get();
  const days = Object.keys(db.traffic).sort().slice(-7).reverse();
  const dayLines = days.length
    ? days.map((d) => `\`${d}\` — ↓ ${bytes(db.traffic[d].rx)} | ↑ ${bytes(db.traffic[d].tx)}`).join('\n')
    : '_данных за последние дни пока нет_';

  const top = [...db.clients]
    .sort((a, b) => ((b.usage?.rx || 0) + (b.usage?.tx || 0)) - ((a.usage?.rx || 0) + (a.usage?.tx || 0)))
    .slice(0, 10);
  const topLines = top.length
    ? top.map((c, i) => `${i + 1}. ${c.usage?.online ? '🟢' : '⚪️'} *${c.name}*: ↓ ${bytes(c.usage?.rx || 0)} ↑ ${bytes(c.usage?.tx || 0)}`).join('\n')
    : '_клиентов нет_';

  return [
    '*📈 Отчёт по трафику*',
    '',
    '*По дням (последние 7 дн.):*',
    dayLines,
    '',
    '*Топ-10 клиентов:*',
    topLines
  ].join('\n');
}

async function buildPortsText(): Promise<string> {
  const rep = await scanPorts();
  const extBusy = rep.listening.filter((x) => x.scope === 'external');
  const busyLines = extBusy.slice(0, 20).map((p) =>
    `🔴 \`${p.port}/${p.proto.toUpperCase()}\` — ${p.process || 'system'}${p.pid ? ` (pid ${p.pid})` : ''}`
  );
  const closedItems = rep.scanned.filter((x) => x.status === 'closed');
  return [
    '*🔌 Сканер портов сервера*',
    `Фаервол: \`${rep.firewall.type}\` (политика: \`${rep.firewall.defaultPolicy}\`)`,
    `Занято всего: TCP *${rep.summary.totalBusyTcp}* | UDP *${rep.summary.totalBusyUdp}*`,
    '',
    '*Внешние занятые порты:*',
    busyLines.length ? busyLines.join('\n') : '_внешних занятых портов не найдено_',
    '',
    closedItems.length ? `*Закрытые фаерволом:* ${closedItems.map((c) => `${c.port}/${c.proto}`).join(', ')}\n` : '',
    '*✅ Рекомендуемые свободные порты:*',
    `Панель (TCP): \`${rep.recommendedPanelPorts.join(', ') || 'нет'}\``,
    `AmneziaWG (UDP): \`${rep.recommendedAwgPorts.join(', ') || 'нет'}\``
  ].filter(Boolean).join('\n');
}

function buildObfText(): string {
  const o = store.get().settings.server.obf;
  const i1Preview = o.I1 ? `${o.I1.slice(0, 48)}${o.I1.length > 48 ? '…' : ''} (${o.I1.length} симв.)` : 'не задан';
  return [
    `*🛡 Параметры обфускации AWG ${o.version}*`,
    `MTU: \`${obf.mtu(o)}\``,
    `Jc=\`${o.Jc}\` Jmin=\`${o.Jmin}\` Jmax=\`${o.Jmax}\``,
    `S1=\`${o.S1}\` S2=\`${o.S2}\`${o.version !== '1.5' ? ` S3=\`${o.S3}\` S4=\`${o.S4}\`` : ''}`,
    `H1=\`${o.H1}\``,
    `H2=\`${o.H2}\``,
    `H3=\`${o.H3}\``,
    `H4=\`${o.H4}\``,
    o.version !== '1.5' ? `I1: \`${i1Preview}\`` : '',
    o.I2 ? `I2: задан (${o.I2.length} симв.)` : '',
    (o.version === '3.0' || o.version === '3.1') && o.ContentPaddingAddition ? `ContentPaddingAddition: \`${o.ContentPaddingAddition}\`` : '',
    o.version === '3.1' ? `RandomTrailers: \`${o.RandomTrailers || 'off'}\` | DisableCookies: \`${o.DisableCookies || 'off'}\`` : '',
    o.version === '3.1' && o.HeaderProtectionKey ? `HeaderProtectionKey: задан (32B)` : '',
    '',
    '_Изменить: /obf quic [домен] | /obf sip | /obf 3.1 | /obf 3.0 | /obf 2.0 | /obf 1.5_'
  ].filter(Boolean).join('\n');
}

// ---------- Выполнение команд ----------
async function dispatchCommand(chatId: string | number, cmd: string, args: string) {
  if (cmd === '/menu') {
    await sendMessage(chatId, '*🛡️ Панель управления AmneziaWG*\nВыберите действие или используйте команды (/help):', {
      replyMarkup: MAIN_MENU_KB
    });
    return;
  }

  if (cmd === '/help') {
    await sendMessage(chatId, HELP, { replyMarkup: MAIN_MENU_KB });
    return;
  }

  if (cmd === '/status') {
    await awgctl.fetchStats().catch(() => {});
    await sendMessage(chatId, buildStatusText(), { replyMarkup: MAIN_MENU_KB });
    return;
  }

  if (cmd === '/metrics') {
    await sendMessage(chatId, buildMetricsText());
    return;
  }

  if (cmd === '/load') {
    await sendMessage(chatId, await buildLoadText());
    return;
  }

  if (cmd === '/traffic') {
    await awgctl.fetchStats().catch(() => {});
    await sendMessage(chatId, buildTrafficText());
    return;
  }

  if (cmd === '/ports') {
    await sendMessage(chatId, await buildPortsText());
    return;
  }

  if (cmd === '/peers') {
    await awgctl.fetchStats().catch(() => {});
    const db = store.get();
    if (!db.clients.length) return void (await sendMessage(chatId, 'Клиентов пока нет. Создайте: `/add Имя`'));
    const lines = db.clients.map((c) => {
      const st = c.enabled ? (c.usage?.online ? '🟢' : '⚪️') : '🔴';
      const lim = c.trafficLimitGb > 0 ? ` / ${c.trafficLimitGb} ГБ` : '';
      const hs = c.usage?.lastHandshake && c.usage.lastHandshake !== '—' ? ` | ⏱ ${c.usage.lastHandshake}` : '';
      return `${st} *${c.name}* — \`${c.ip}\`${lim}\n    ↓ ${bytes(c.usage?.rx || 0)} ↑ ${bytes(c.usage?.tx || 0)}${hs}${c.expiresAt ? ' | до ' + c.expiresAt : ''}`;
    });
    await sendMessage(chatId, `*👥 Клиенты (${db.clients.length}):*\n\n` + lines.join('\n'));
    return;
  }

  if (cmd === '/peer') {
    const c = findPeer(args);
    if (!c) return void (await sendMessage(chatId, 'Клиент не найден. Использование: `/peer Имя`'));
    const usedGb = ((c.usage?.rx || 0) + (c.usage?.tx || 0)) / (1024 ** 3);
    const lines = [
      `*👤 Клиент: ${c.name}*`,
      `Статус: ${c.enabled ? (c.usage?.online ? '🟢 Онлайн' : '⚪️ Включён (офлайн)') : '🔴 Отключён'}`,
      `IP: \`${c.ip}\` | Маршрутизация: \`${c.mode}\``,
      `Трафик: ↓ ${bytes(c.usage?.rx || 0)} | ↑ ${bytes(c.usage?.tx || 0)} (${usedGb.toFixed(2)} ГБ)`,
      `Лимит: ${c.trafficLimitGb > 0 ? c.trafficLimitGb + ' ГБ' : 'безлимит'}`,
      `Срок действия: ${c.expiresAt || 'бессрочно'}`,
      `Последний handshake: ${c.usage?.lastHandshake || '—'}`,
      `Создан: ${c.createdAt.slice(0, 10)}`
    ];
    await sendMessage(chatId, lines.join('\n'));
    return;
  }

  if (cmd === '/add') {
    const parts = args.split(/\s+/).filter(Boolean);
    const name = parts[0] || '';
    const modeArg = parts[1]?.toLowerCase();
    const mode: RoutingMode | undefined =
      modeArg === 'full' || modeArg === 'ru' || modeArg === 'nolocal' ? modeArg : undefined;
    if (!name) return void (await sendMessage(chatId, 'Укажите имя: `/add iPhone-Алексей [full|ru|nolocal]`'));
    const created = await createPeer(name, 'telegram', mode);
    if (created.error || !created.client) return void (await sendMessage(chatId, created.error || 'Ошибка'));
    await sendClientConfig(chatId, created.client);
    return;
  }

  if (cmd === '/key') {
    const c = findPeer(args);
    if (!c) return void (await sendMessage(chatId, 'Клиент не найден. Список: /peers'));
    await sendClientConfig(chatId, c);
    return;
  }

  if (cmd === '/clash') {
    const c = findPeer(args);
    if (!c) return void (await sendMessage(chatId, 'Клиент не найден. Использование: `/clash Имя`'));
    const db = store.get();
    const yaml = conf.buildMihomoYaml(db, c);
    await sendDocumentRaw(
      chatId,
      Buffer.from(yaml, 'utf8'),
      `${c.name}-kotawg-mihomo.yaml`,
      `Умный роутинг KotAWG (RU мимо VPN + AI/Google/YouTube через AWG ${db.settings.server.obf.version})`
    );
    return;
  }

  if (cmd === '/on' || cmd === '/off') {
    const c = findPeer(args);
    if (!c) return void (await sendMessage(chatId, 'Клиент не найден.'));
    c.enabled = cmd === '/on';
    if (c.usage) c.usage.online = false;
    store.save();
    await awgctl.syncPeers();
    store.audit(cmd === '/on' ? 'client.enable' : 'client.disable', 'telegram', c.name);
    await sendMessage(chatId, cmd === '/on' ? `✅ *${c.name}* включён` : `⛔️ *${c.name}* отключён`);
    return;
  }

  if (cmd === '/del') {
    const db = store.get();
    const idx = db.clients.findIndex((c) => c.name.toLowerCase() === args.toLowerCase());
    if (idx < 0) return void (await sendMessage(chatId, 'Клиент не найден.'));
    const [c] = db.clients.splice(idx, 1);
    store.save();
    await awgctl.syncPeers();
    store.audit('client.delete', 'telegram', c.name);
    await sendMessage(chatId, `🗑 Клиент *${c.name}* удалён`);
    return;
  }

  if (cmd === '/limit') {
    const [name, gbStr] = args.split(/\s+/);
    const c = findPeer(name);
    const gb = Number(gbStr);
    if (!c || Number.isNaN(gb) || gb < 0) {
      return void (await sendMessage(chatId, 'Использование: `/limit Имя 50` (0 = безлимит)'));
    }
    c.trafficLimitGb = gb;
    store.save();
    store.audit('client.limit', 'telegram', `${c.name}: ${gb} ГБ`);
    await sendMessage(chatId, `📦 Лимит для *${c.name}*: ${gb > 0 ? gb + ' ГБ' : 'безлимит'}`);
    return;
  }

  if (cmd === '/expire') {
    const [name, daysStr] = args.split(/\s+/);
    const c = findPeer(name);
    const days = parseInt(daysStr, 10);
    if (!c || Number.isNaN(days) || days < 0) {
      return void (await sendMessage(chatId, 'Использование: `/expire Имя 30` (0 = бессрочно)'));
    }
    c.expiresAt = days > 0 ? new Date(Date.now() + days * 86400000).toISOString().slice(0, 10) : '';
    store.save();
    store.audit('client.expire', 'telegram', `${c.name}: ${c.expiresAt || 'бессрочно'}`);
    await sendMessage(chatId, `📅 Срок доступа для *${c.name}*: ${c.expiresAt || 'бессрочно'}`);
    return;
  }

  if (cmd === '/obf') {
    const parts = args.split(/\s+/).filter(Boolean);
    const sub = parts[0]?.toLowerCase();
    if (!sub) {
      await sendMessage(chatId, buildObfText());
      return;
    }
    const db = store.get();
    const s = db.settings.server;
    if (sub === 'quic') {
      const q = generateQuicI1(parts[1]);
      if (s.obf.version === '1.5') s.obf.version = '2.0';
      s.obf.I1 = q.i1;
      s.obf.I2 = '';
      store.persistNow();
      store.audit('server.obf.quic', 'telegram', `SNI: ${q.sni}`);
      const res = await awgctl.applyConfig();
      await sendMessage(chatId, `✅ Сгенерирован и применён QUIC v1 Initial (SNI: \`${q.sni}\`).\n${res.message}\nВыдайте обновлённые конфиги: /key Имя`);
      return;
    }
    if (sub === 'dns' || sub === 'quic1') {
      if (s.obf.version === '1.5') s.obf.version = '2.0';
      const d = parts[1] ? generateDnsI1(parts[1]) : { i1: I1_AMNEZIA_DNS_DEFAULT, domain: 'Amnezia 5.1 Default' };
      s.obf.I1 = d.i1;
      s.obf.I2 = '';
      store.persistNow();
      const res = await awgctl.applyConfig();
      await sendMessage(chatId, `✅ Применена DNS-сигнатура (${d.domain}).\n${res.message}`);
      return;
    }
    if (sub === 'sip') {
      if (s.obf.version === '1.5') s.obf.version = '2.0';
      s.obf.I1 = I1_SIP_INVITE;
      s.obf.I2 = I2_SIP_TRYING;
      store.persistNow();
      store.audit('server.obf.mask', 'telegram', 'SIP INVITE/Trying');
      const res = await awgctl.applyConfig();
      await sendMessage(chatId, `✅ Применена SIP-маскировка (I1 + I2).\n${res.message}`);
      return;
    }
    if (['1.5', '2.0', '3.0', '3.1'].includes(sub)) {
      s.obf = obf.generate(sub as AwgVersion);
      store.persistNow();
      store.audit('server.obf.preset', 'telegram', `AWG ${sub}`);
      const res = await awgctl.applyConfig();
      await sendMessage(chatId, `✅ Переключено на *AWG ${sub}* и применено на сервере!\n${res.message}\nВыдайте клиентам новые конфиги: /key Имя`);
      return;
    }
    await sendMessage(chatId, 'Доступно: `/obf`, `/obf quic [ya.ru]`, `/obf dns [ya.ru]`, `/obf sip`, `/obf 3.1`, `/obf 3.0`, `/obf 2.0`, `/obf 1.5`');
    return;
  }

  if (cmd === '/apply' || cmd === '/restart') {
    await sendMessage(chatId, '⏳ Применяю конфиг и перезапускаю AmneziaWG...');
    const res = await awgctl.applyConfig();
    await sendMessage(chatId, res.ok ? `✅ ${res.message}` : `❌ ${res.message}`);
    return;
  }

  if (cmd === '/logs') {
    const n = Math.max(1, Math.min(30, parseInt(args, 10) || 10));
    const events = store.get().audit.slice(0, n);
    if (!events.length) return void (await sendMessage(chatId, 'Журнал событий пуст.'));
    const lines = events.map((e) => `\`${e.ts.slice(5, 16).replace('T', ' ')}\` *${e.action}* (${e.actor})${e.details ? ': ' + e.details : ''}`);
    await sendMessage(chatId, `*📜 Последние ${events.length} событий:*\n\n` + lines.join('\n'));
    return;
  }

  if (cmd === '/backup') {
    const db = store.get();
    const jsonBuf = Buffer.from(JSON.stringify(db, null, 2), 'utf8');
    const stamp = new Date().toISOString().slice(0, 10);
    await sendDocumentRaw(chatId, jsonBuf, `awg-panel-backup-${stamp}.json`, `Резервная копия базы панели (${db.clients.length} клиентов)`);
    store.audit('backup.export', 'telegram', 'db.json');
    return;
  }
}

// ---------- Обработка обновлений ----------
async function handleUpdate(update: TgUpdate) {
  // Обработка нажатий на inline-кнопки меню
  if (update.callback_query) {
    const cb = update.callback_query;
    const chatId = cb.message?.chat.id;
    await call('answerCallbackQuery', { callback_query_id: cb.id });
    if (!chatId) return;
    if (!(await guardId(cb.from?.id, chatId))) return;
    const data = cb.data || '';
    if (data.startsWith('cmd:')) {
      const cmd = '/' + data.slice(4);
      await dispatchCommand(chatId, cmd, '');
    }
    return;
  }

  const msg = update.message;
  if (!msg?.text) return;
  const chatId = msg.chat.id;
  const text = msg.text.trim();
  const cmd = text.split(/\s+/)[0].split('@')[0].toLowerCase();
  const args = text.split(/\s+/).slice(1).join(' ').trim();

  if (cmd === '/start' || cmd === '/bind') {
    const code = args.split(/\s+/)[0];
    const t = tg();
    if (code && linkCode && code.toUpperCase() === linkCode) {
      const id = String(msg.from?.id ?? chatId);
      if (!t.bound.some((u) => String(u.id) === id)) {
        t.bound.push({ id, name: [msg.from?.first_name, msg.from?.username && '@' + msg.from.username].filter(Boolean).join(' ') });
        store.save();
      }
      linkCode = null;
      store.audit('telegram.bind', 'telegram', `привязан: ${msg.from?.username || id}`);
      await sendMessage(chatId, '✅ Панель привязана к этому чату! Теперь вам доступны все команды.\n\n' + HELP, {
        replyMarkup: MAIN_MENU_KB
      });
      return;
    }
    if (await isBound(msg.from?.id ?? chatId)) {
      await sendMessage(chatId, '*🛡️ Панель управления AmneziaWG*\nВыберите действие или отправьте /help:', {
        replyMarkup: MAIN_MENU_KB
      });
      return;
    }
    await sendMessage(chatId, '🔒 Этот бот управляет VPN-панелью. Для привязки сгенерируйте код привязки в веб-панели (раздел Telegram) и отправьте `/start КОД`');
    return;
  }

  if (!(await guardId(msg.from?.id, chatId))) return;
  await dispatchCommand(chatId, cmd, args);
}

// ---------- Цикл long polling ----------
async function pollLoop() {
  const st = state();
  st.running = true;
  const controller = new AbortController();
  st.controller = controller;
  console.log('[telegram] бот запущен (long polling)');
  // Регистрируем список команд в меню Telegram
  void call('setMyCommands', { commands: BOT_COMMANDS });

  while (st.running) {
    try {
      const token = tg().token;
      if (!token) break;
      const res = await fetch(`${API}/bot${token}/getUpdates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeout: 25, offset: st.offset, drop_pending_updates: st.offset === 0 }),
        signal: controller.signal
      });
      const json = (await res.json()) as { ok: boolean; result?: TgUpdate[] };
      if (json.ok && Array.isArray(json.result)) {
        for (const u of json.result) {
          st.offset = u.update_id + 1;
          try { await handleUpdate(u); } catch (e) { console.error('[telegram] handle:', (e as Error).message); }
        }
      }
    } catch (e) {
      if (!st.running) break;
      const msg = (e as Error).message || '';
      if (!msg.includes('timeout') && !msg.includes('abort')) await new Promise((r) => setTimeout(r, 5000));
    }
  }
  st.running = false;
  console.log('[telegram] бот остановлен');
}

export function start(token?: string) {
  const t = token ?? tg().token;
  stop();
  if (!t) return;
  setTimeout(() => { if (tg().token) void pollLoop(); }, 300);
}

export function stop() {
  const st = state();
  st.running = false;
  try { st.controller?.abort(); } catch { /* noop */ }
  st.controller = undefined;
}

export function notify(flag: boolean, text: string) {
  if (!flag || !state().running) return;
  for (const u of tg().bound) {
    void sendMessage(u.id, text);
  }
}

export function notifyAll(text: string) { notify(true, text); }

export function status() {
  return { configured: !!tg().token, running: state().running, bound: tg().bound, hasCode: !!linkCode };
}

export function generateLinkCode(): string {
  linkCode = crypto.randomBytes(3).toString('hex').toUpperCase();
  return linkCode;
}
