// ============================================
// awgctl.ts — управление AmneziaWG на сервере
// (применение конфига, статистика, статус, лимиты)
// ============================================
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import * as store from './store';
import * as conf from './conf';
import { generateKeypair, pubFromPriv } from './keys';
import type { Client, AwgVersion } from './types';

export const AWG_CONF_DIR = '/etc/amnezia/amneziawg';

// runtime — в globalThis: Turbopack дублирует модули между роутами,
// без этого у каждого маршрута свой «статус интерфейса» и UI показывает ложное состояние.
const g = globalThis as unknown as { __awgRuntime?: typeof runtime };
export const runtime: {
  demo: boolean; awgInstalled: boolean; ifaceUp: boolean;
  toolVersion: string; moduleVersion: string; detectedIp: string; lastApplyMessage: string;
} = g.__awgRuntime ?? {
  demo: true,          // true, если утилиты AWG не найдены (режим конфигуратора)
  awgInstalled: false,
  ifaceUp: false,
  toolVersion: '',
  moduleVersion: '',
  detectedIp: '',
  lastApplyMessage: ''
};
g.__awgRuntime = runtime;

function sh(bin: string, args: string[], timeout = 15000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message || '').toString().slice(0, 400)));
      resolve(stdout.toString());
    });
  });
}

export function detectPrimaryIp(): string {
  if (process.env.SERVER_IP) return process.env.SERVER_IP;
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const i of ifaces[name] || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return '127.0.0.1';
}

export async function detect() {
  runtime.awgInstalled = false;
  runtime.ifaceUp = false;
  try {
    await sh('which', ['awg']);
    runtime.awgInstalled = true;
  } catch {
    try {
      await sh('which', ['wg']);
      runtime.awgInstalled = true; // хотя бы wg-tools: ключи генерим, но интерфейс awg не поднять
    } catch { /* noop */ }
  }
  try { runtime.toolVersion = (await sh('awg', ['--version'], 5000)).split('\n')[0].trim(); } catch { runtime.toolVersion = ''; }
  try {
    const out = await sh('modinfo', ['-F', 'version', 'amneziawg'], 5000);
    runtime.moduleVersion = out.trim();
  } catch { runtime.moduleVersion = ''; }
  try {
    await sh('ip', ['link', 'show', store.get().settings.server.iface || 'awg0'], 4000);
    runtime.ifaceUp = true;
  } catch { /* noop */ }
  runtime.demo = !runtime.awgInstalled;
  runtime.detectedIp = detectPrimaryIp();
  return runtime;
}

// Записать конфиг и перезапустить интерфейс
export async function applyConfig() {
  const db = store.get();
  const s = db.settings.server;
  const text = conf.buildServerConf(db);
  fs.mkdirSync(AWG_CONF_DIR, { recursive: true });
  const file = path.join(AWG_CONF_DIR, `${s.iface || 'awg0'}.conf`);
  fs.writeFileSync(file, text, { mode: 0o600 });
  store.audit('server.apply', 'system', file);

  if (!runtime.awgInstalled) {
    runtime.lastApplyMessage = `Конфиг сохранён в ${file}. Утилиты AWG не найдены — установите модуль ядра AmneziaWG (install.sh или инструкция во вкладке «Сервер»).`;
    return { ok: true, demo: true, message: runtime.lastApplyMessage, file };
  }
  try { await sh('systemctl', ['enable', `awg-quick@${s.iface}`], 10000); } catch { /* noop */ }
  try { await sh('awg-quick', ['down', s.iface], 20000); } catch { /* noop */ }
  try {
    await sh('awg-quick', ['up', s.iface], 25000);
    await detect();
    return { ok: true, message: `Конфиг применён: интерфейс ${s.iface} перезапущен (${file})`, file };
  } catch (e) {
    await detect();
    return { ok: false, message: 'Ошибка awg-quick: ' + (e as Error).message, file };
  }
}

export async function detectWanIface(): Promise<string> {
  if (process.env.WAN_IFACE) return process.env.WAN_IFACE.trim();
  try {
    const out = await sh('ip', ['route', 'get', '8.8.8.8'], 4000);
    const m = out.match(/\bdev\s+(\S+)/);
    if (m?.[1]) return m[1];
  } catch { /* noop */ }
  return 'eth0';
}

// Импорт существующего /etc/amnezia/amneziawg/<iface>.conf при первом запуске панели,
// чтобы ключи и параметры обфускации из install.sh совпадали с базой панели на 100%.
export function importExistingServerConf(): boolean {
  const db = store.get();
  const s = db.settings.server;
  if (s.privateKey && s.publicKey && s.obf.H1) return false;
  const file = path.join(AWG_CONF_DIR, `${s.iface || 'awg0'}.conf`);
  if (!fs.existsSync(file)) return false;
  try {
    const text = fs.readFileSync(file, 'utf8');
    const ifaceBlock = text.split(/^\s*\[Peer\]/m)[0] || text;
    const kv: Record<string, string> = {};
    for (const raw of ifaceBlock.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('[')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim();
      kv[k] = v;
    }
    if (!kv.PrivateKey) return false;
    s.privateKey = kv.PrivateKey;
    s.publicKey = pubFromPriv(kv.PrivateKey);
    if (kv.ListenPort) s.port = parseInt(kv.ListenPort, 10) || s.port;
    if (kv.Address) {
      s.serverIp = kv.Address;
      const m = kv.Address.match(/^(\d+\.\d+\.\d+)\.\d+(\/\d+)?$/);
      if (m) s.subnet = `${m[1]}.0${m[2] || '/24'}`;
    }
    if (kv.MTU) s.mtu = parseInt(kv.MTU, 10) || s.mtu;
    const has31 = !!(kv.HeaderProtectionKey || kv.RandomTrailers || kv.DisableCookies);
    const has30 = !!(kv.ContentPaddingAddition || kv.RekeyAfterTime || kv.RekeyTimeout || kv.RejectAfterTime);
    const has20 = !!(kv.S3 || kv.S4 || kv.I1 || (kv.H1 && kv.H1.includes('-')));
    const version: AwgVersion = has31 ? '3.1' : has30 ? '3.0' : has20 ? '2.0' : '1.5';
    s.obf.version = version;
    if (kv.Jc) s.obf.Jc = parseInt(kv.Jc, 10);
    if (kv.Jmin) s.obf.Jmin = parseInt(kv.Jmin, 10);
    if (kv.Jmax) s.obf.Jmax = parseInt(kv.Jmax, 10);
    if (kv.S1 !== undefined) s.obf.S1 = parseInt(kv.S1, 10);
    if (kv.S2 !== undefined) s.obf.S2 = parseInt(kv.S2, 10);
    if (kv.S3 !== undefined) s.obf.S3 = parseInt(kv.S3, 10);
    if (kv.S4 !== undefined) s.obf.S4 = parseInt(kv.S4, 10);
    if (kv.H1) s.obf.H1 = kv.H1;
    if (kv.H2) s.obf.H2 = kv.H2;
    if (kv.H3) s.obf.H3 = kv.H3;
    if (kv.H4) s.obf.H4 = kv.H4;
    if (kv.I1 !== undefined) s.obf.I1 = kv.I1;
    if (kv.I2 !== undefined) s.obf.I2 = kv.I2;
    if (kv.I3 !== undefined) s.obf.I3 = kv.I3;
    if (kv.I4 !== undefined) s.obf.I4 = kv.I4;
    if (kv.I5 !== undefined) s.obf.I5 = kv.I5;
    if (kv.HeaderProtectionKey) s.obf.HeaderProtectionKey = kv.HeaderProtectionKey;
    if (kv.ContentPaddingAddition) s.obf.ContentPaddingAddition = kv.ContentPaddingAddition;
    if (kv.RekeyAfterTime) s.obf.RekeyAfterTime = kv.RekeyAfterTime;
    if (kv.RekeyTimeout) s.obf.RekeyTimeout = kv.RekeyTimeout;
    if (kv.RejectAfterTime) s.obf.RejectAfterTime = kv.RejectAfterTime;
    if (kv.KeepaliveTimeout) s.obf.KeepaliveTimeout = kv.KeepaliveTimeout;
    if (kv.MaxHandshakeAttempts) s.obf.MaxHandshakeAttempts = kv.MaxHandshakeAttempts;
    if (kv.RandomTrailers) s.obf.RandomTrailers = kv.RandomTrailers;
    if (kv.DisableCookies) s.obf.DisableCookies = kv.DisableCookies;
    if (kv.MTU) s.obf.MTU = parseInt(kv.MTU, 10);
    store.persistNow();
    console.log(`[init] Импортирован существующий конфиг ${file} (AWG ${version}, порт ${s.port})`);
    return true;
  } catch (e) {
    console.error('[init] Ошибка импорта конфига:', (e as Error).message);
    return false;
  }
}

// Быстрая синхронизация пиров без разрыва соединений (awg syncconf)
export async function syncPeers() {
  const db = store.get();
  const iface = db.settings.server.iface || 'awg0';
  // Всегда обновляем файл конфига на диске, чтобы пиры сохранились после перезагрузки
  try {
    fs.mkdirSync(AWG_CONF_DIR, { recursive: true });
    fs.writeFileSync(path.join(AWG_CONF_DIR, `${iface}.conf`), conf.buildServerConf(db), { mode: 0o600 });
  } catch (e) {
    console.error('[awgctl] write conf:', (e as Error).message);
  }
  if (!runtime.awgInstalled || !runtime.ifaceUp) return;
  try {
    const stripText = conf.buildStripServerConf(db);
    const tmp = path.join(store.DATA_DIR, '.syncconf.tmp');
    fs.writeFileSync(tmp, stripText, { mode: 0o600 });
    await sh('awg', ['syncconf', iface, tmp], 10000);
    try { fs.unlinkSync(tmp); } catch { /* noop */ }
  } catch (e) {
    console.error('[awgctl] syncconf:', (e as Error).message);
  }
}

function fmtAgo(sec: number): string {
  if (sec < 60) return `${sec} сек. назад`;
  if (sec < 3600) return `${Math.floor(sec / 60)} мин. назад`;
  if (sec < 86400) return `${Math.floor(sec / 3600)} ч. назад`;
  return `${Math.floor(sec / 86400)} дн. назад`;
}

// Демо-режим (нет утилит AWG): имитация живого трафика
const gDemo = globalThis as unknown as { __awgDemoTotals?: { rx: number; tx: number } };
function demoSimulate(db: { clients: Client[] }) {
  const clients = db.clients.filter((c) => c.enabled);
  if (!clients.length) return;
  for (const c of clients) {
    if (!c.usage) c.usage = { rx: 0, tx: 0, online: false, lastHandshake: '—' };
    if (Math.random() < 0.25) continue; // часть «спит»
    c.usage.rx = (c.usage.rx || 0) + Math.floor(Math.random() * 900000) + 40000;
    c.usage.tx = (c.usage.tx || 0) + Math.floor(Math.random() * 260000) + 8000;
    c.usage.online = true;
    c.usage.lastHandshake = `${Math.floor(Math.random() * 40) + 2} сек. назад`;
  }
  // суточный счётчик трафика (дельта по суммарным значениям клиентов)
  const rx = clients.reduce((s, c) => s + (c.usage?.rx || 0), 0);
  const tx = clients.reduce((s, c) => s + (c.usage?.tx || 0), 0);
  const prev = gDemo.__awgDemoTotals || { rx, tx };
  const dRx = Math.max(0, rx - prev.rx), dTx = Math.max(0, tx - prev.tx);
  gDemo.__awgDemoTotals = { rx, tx };
  if (dRx > 0 || dTx > 0) store.addTraffic(dRx, dTx);
  store.save();
}

// Парсинг `awg show <iface> dump`
export async function fetchStats() {
  const db = store.get();
  let changed = false;
  if (!runtime.awgInstalled) {
    if (store.isDemo()) demoSimulate(db);
    return;
  }
  let out = '';
  try {
    out = await sh('awg', ['show', db.settings.server.iface, 'dump'], 10000);
  } catch {
    await detect();
    return;
  }
  const lines = out.trim().split('\n').slice(1);
  const byPub: Record<string, { handshake: number; rx: number; tx: number }> = {};
  for (const line of lines) {
    const p = line.split('\t');
    if (p.length < 7) continue;
    byPub[p[0]] = {
      handshake: parseInt(p[4], 10) || 0,
      rx: parseInt(p[5], 10) || 0,
      tx: parseInt(p[6], 10) || 0
    };
  }
  const now = Math.floor(Date.now() / 1000);
  for (const c of db.clients) {
    const st = byPub[c.publicKey];
    if (!st) continue;
    if (st.rx > (c.usage?.rx || 0)) { c.usage = c.usage || { rx: 0, tx: 0, online: false, lastHandshake: '—' }; c.usage.rx = st.rx; changed = true; }
    if (st.tx > (c.usage?.tx || 0)) { c.usage = c.usage || { rx: 0, tx: 0, online: false, lastHandshake: '—' }; c.usage.tx = st.tx; changed = true; }
    const online = st.handshake > 0 && now - st.handshake < 180;
    const hs = st.handshake > 0 ? fmtAgo(now - st.handshake) : '—';
    if (c.usage?.online !== online || c.usage?.lastHandshake !== hs) {
      c.usage = c.usage || { rx: 0, tx: 0, online: false, lastHandshake: '—' };
      c.usage.online = online;
      c.usage.lastHandshake = hs;
      changed = true;
    }
  }
  await detect();
  if (changed) store.save();
}

// Контроль лимитов и сроков; возвращает список событий для Telegram
export async function enforceLimits() {
  const db = store.get();
  const s = db.settings.server;
  const events: { client: Client; reason: string }[] = [];
  const now = Date.now();
  for (const c of db.clients) {
    if (!c.enabled) continue;
    let reason: string | null = null;
    if (s.autoDisableExpired !== false && c.expiresAt && new Date(c.expiresAt + 'T23:59:59') < now) {
      reason = `истёк срок доступа (${c.expiresAt})`;
    }
    if (!reason && s.autoDisableLimit !== false && c.trafficLimitGb > 0) {
      const used = ((c.usage?.rx || 0) + (c.usage?.tx || 0)) / (1024 ** 3);
      if (used >= c.trafficLimitGb) reason = `исчерпан лимит трафика (${used.toFixed(1)} из ${c.trafficLimitGb} ГБ)`;
    }
    if (reason) {
      c.enabled = false;
      if (c.usage) c.usage.online = false;
      events.push({ client: c, reason });
      store.audit('client.autodisable', 'system', `${c.name}: ${reason}`);
    }
  }
  if (events.length) {
    store.save();
    await syncPeers();
  }
  return events;
}

// Генерация и сохранение ключей сервера при первом старте
export async function ensureServerKeys() {
  const db = store.get();
  const s = db.settings.server;
  if (!s.privateKey || !s.publicKey) {
    const kp = await generateKeypair();
    s.privateKey = kp.privateKey;
    s.publicKey = kp.publicKey;
    console.log('[init] Сгенерированы ключи сервера:', s.publicKey.slice(0, 20) + '…');
  }
  if (!s.endpoint || s.endpoint === '127.0.0.1') s.endpoint = runtime.detectedIp !== '127.0.0.1' ? runtime.detectedIp : s.endpoint;
  store.persistNow();
}
