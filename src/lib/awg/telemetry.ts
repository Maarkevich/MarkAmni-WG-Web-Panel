// ============================================
// telemetry.ts — лёгкая адаптивная телеметрия сервера: CPU, RAM, диск, сеть, история
//  - Когда открыт дашборд: шаг 2 с (плавный живой график)
//  - В фоновом режиме (панель закрыта / идёт онлайн-игра): шаг 15 с (минимум пробуждений CPU)
//  - Системный вызов statfsSync('/') кэшируется на 60 с
// ============================================
import os from 'os';
import fs from 'fs';
import type { TelemetrySnapshot } from './types';
import { get, addTraffic } from './store';

const SERIES_MAX = 120;
const ACTIVE_INTERVAL_MS = 2000;
const IDLE_INTERVAL_MS = 15000;
const VIEWER_TTL_MS = 35000;
const DISK_CACHE_MS = 60000;

const CPU_CORES = os.cpus().length || 1;
const CPU_MODEL = os.cpus()[0]?.model?.split('@')[0]?.trim() || '';
const PLATFORM_STR = `${os.type()} ${os.release()}`;

const g = globalThis as unknown as {
  __awgTelemetry?: {
    series: { t: number; cpu: number; rx: number; tx: number }[];
    lastCpu: { idle: number; total: number } | null;
    lastNet: { totalRx: number; totalTx: number; awgRx: number; awgTx: number; ts: number } | null;
    lastDisk: { total: number; used: number; ts: number } | null;
    cache: TelemetrySnapshot | null;
    lastViewerAt: number;
    currentInterval: number;
  };
  __awgTelemetryTimer?: ReturnType<typeof setInterval>;
};

function getG() {
  if (!g.__awgTelemetry) {
    g.__awgTelemetry = {
      series: [],
      lastCpu: null,
      lastNet: null,
      lastDisk: null,
      cache: null,
      lastViewerAt: 0,
      currentInterval: 0
    };
  }
  return g.__awgTelemetry;
}

function cpuTimes() {
  const cpus = os.cpus();
  let idle = 0, total = 0;
  for (const c of cpus) {
    idle += c.times.idle;
    total += c.times.idle + c.times.user + c.times.nice + c.times.sys + c.times.irq;
  }
  return { idle, total };
}

function netCounters() {
  try {
    const text = fs.readFileSync('/proc/net/dev', 'utf8');
    let totalRx = 0, totalTx = 0, awgRx = 0, awgTx = 0;
    const iface = get().settings.server.iface || 'awg0';
    for (const line of text.split('\n').slice(2)) {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      const name = line.slice(0, idx).trim();
      const cols = line.slice(idx + 1).trim().split(/\s+/);
      const rx = Number(cols[0]) || 0;
      const tx = Number(cols[8]) || 0;
      if (name === iface) { awgRx = rx; awgTx = tx; }
      if (name === 'lo') continue;
      totalRx += rx;
      totalTx += tx;
    }
    return { totalRx, totalTx, awgRx, awgTx };
  } catch {
    return { totalRx: 0, totalTx: 0, awgRx: 0, awgTx: 0 };
  }
}

function diskUsage(now: number) {
  const st = getG();
  if (st.lastDisk && now - st.lastDisk.ts < DISK_CACHE_MS) {
    return st.lastDisk;
  }
  try {
    const fsSt = fs.statfsSync('/');
    const total = Number(fsSt.blocks) * Number(fsSt.bsize);
    const free = Number(fsSt.bavail) * Number(fsSt.bsize);
    st.lastDisk = { total, used: total - free, ts: now };
    return st.lastDisk;
  } catch {
    return { total: 0, used: 0, ts: now };
  }
}

function scheduleLoop(intervalMs: number) {
  const st = getG();
  if (st.currentInterval === intervalMs && g.__awgTelemetryTimer) return;
  if (g.__awgTelemetryTimer) clearInterval(g.__awgTelemetryTimer);
  st.currentInterval = intervalMs;
  const timer = setInterval(() => {
    sample();
    const idle = Date.now() - getG().lastViewerAt > VIEWER_TTL_MS;
    const wanted = idle ? IDLE_INTERVAL_MS : ACTIVE_INTERVAL_MS;
    if (wanted !== getG().currentInterval) scheduleLoop(wanted);
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  g.__awgTelemetryTimer = timer;
}

export function sample(): TelemetrySnapshot {
  const st = getG();
  const now = Date.now();
  const cpuNow = cpuTimes();
  let cpuPct = 0;
  if (st.lastCpu) {
    const dTotal = cpuNow.total - st.lastCpu.total;
    const dIdle = cpuNow.idle - st.lastCpu.idle;
    cpuPct = dTotal > 0 ? Math.min(100, Math.round((1 - dIdle / dTotal) * 100)) : 0;
  }
  st.lastCpu = cpuNow;

  const netNow = netCounters();
  let rxSec = 0, txSec = 0, awgRxSec = 0, awgTxSec = 0;
  let dAwgRx = 0, dAwgTx = 0;
  if (st.lastNet) {
    const dt = Math.max(0.5, (now - st.lastNet.ts) / 1000);
    rxSec = Math.max(0, netNow.totalRx - st.lastNet.totalRx) / dt;
    txSec = Math.max(0, netNow.totalTx - st.lastNet.totalTx) / dt;
    dAwgRx = Math.max(0, netNow.awgRx - st.lastNet.awgRx);
    dAwgTx = Math.max(0, netNow.awgTx - st.lastNet.awgTx);
    awgRxSec = dAwgRx / dt;
    awgTxSec = dAwgTx / dt;
  }
  st.lastNet = { ...netNow, ts: now };

  if (dAwgRx > 0 || dAwgTx > 0) addTraffic(dAwgRx, dAwgTx);

  const memTotal = os.totalmem();
  const memFree = os.freemem();
  const disk = diskUsage(now);

  const point = {
    t: now,
    cpu: cpuPct,
    rx: Math.round(rxSec),
    tx: Math.round(txSec)
  };
  st.series.push(point);
  if (st.series.length > SERIES_MAX) st.series.shift();

  const cache: TelemetrySnapshot = {
    cpu: cpuPct,
    cpuCores: CPU_CORES,
    cpuModel: CPU_MODEL,
    load: os.loadavg().map((v) => +v.toFixed(2)),
    ramUsed: memTotal - memFree,
    ramTotal: memTotal,
    diskUsed: disk.used,
    diskTotal: disk.total,
    uptime: os.uptime(),
    platform: PLATFORM_STR,
    net: {
      rxSec: Math.round(rxSec), txSec: Math.round(txSec),
      awgRxSec: Math.round(awgRxSec), awgTxSec: Math.round(awgTxSec),
      totalRx: netNow.totalRx, totalTx: netNow.totalTx,
      awgTotalRx: netNow.awgRx, awgTotalTx: netNow.awgTx
    },
    t: point.t
  };
  st.cache = cache;
  return cache;
}

export function start(intervalMs = IDLE_INTERVAL_MS) {
  sample();
  scheduleLoop(intervalMs);
}

export function snapshot(): TelemetrySnapshot {
  const st = getG();
  const wasIdle = Date.now() - st.lastViewerAt > VIEWER_TTL_MS;
  st.lastViewerAt = Date.now();
  if (wasIdle) {
    sample();
    scheduleLoop(ACTIVE_INTERVAL_MS);
  }
  return { ...(st.cache || sample()), series: st.series.slice(-120) };
}
