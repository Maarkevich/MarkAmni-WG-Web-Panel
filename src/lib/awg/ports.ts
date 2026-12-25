// ============================================
// ports.ts — сканер занятых, свободных (открытых) и закрытых портов сервера
// Использует ss -tulnp, ufw / iptables для определения состояния портов
// ============================================
import { execFile } from 'child_process';
import net from 'net';

export type PortStatus = 'busy' | 'open' | 'closed';

export interface ListeningPort {
  proto: 'tcp' | 'udp';
  port: number;
  address: string;
  scope: 'external' | 'localhost';
  process: string;
  pid: number | null;
}

export interface PortScanItem {
  port: number;
  proto: 'tcp' | 'udp';
  status: PortStatus;
  scope?: 'external' | 'localhost';
  process?: string;
  pid?: number | null;
  firewall?: string;
  note?: string;
}

export interface PortScanReport {
  timestamp: string;
  firewall: {
    type: 'ufw' | 'iptables' | 'none';
    defaultPolicy: string;
    active: boolean;
  };
  listening: ListeningPort[];
  scanned: PortScanItem[];
  recommendedPanelPorts: number[];
  recommendedAwgPorts: number[];
  summary: {
    totalBusyTcp: number;
    totalBusyUdp: number;
    scannedOpen: number;
    scannedBusy: number;
    scannedClosed: number;
  };
}

export const COMMON_SCAN_PORTS: { port: number; proto: 'tcp' | 'udp'; note: string }[] = [
  { port: 22, proto: 'tcp', note: 'SSH' },
  { port: 80, proto: 'tcp', note: 'HTTP / Nginx' },
  { port: 443, proto: 'tcp', note: 'HTTPS / Reality' },
  { port: 443, proto: 'udp', note: 'QUIC / HTTP3 / Hysteria' },
  { port: 500, proto: 'udp', note: 'IPSec / AWG (рекомендуется)' },
  { port: 3000, proto: 'tcp', note: 'Web / Node' },
  { port: 3080, proto: 'tcp', note: 'Панель (по умолчанию)' },
  { port: 4500, proto: 'udp', note: 'NAT-T / AWG (рекомендуется)' },
  { port: 8080, proto: 'tcp', note: 'HTTP-alt / Панель' },
  { port: 8443, proto: 'tcp', note: 'HTTPS-alt / Панель' },
  { port: 8880, proto: 'tcp', note: 'Панель (альтернатива)' },
  { port: 9443, proto: 'tcp', note: 'Панель (альтернатива)' },
  { port: 2053, proto: 'tcp', note: 'Панель (Cloudflare порт)' },
  { port: 2083, proto: 'tcp', note: 'Панель (Cloudflare порт)' },
  { port: 51820, proto: 'udp', note: 'WireGuard (часто режется мобильными операторами РФ)' },
  { port: 55424, proto: 'udp', note: 'AmneziaVPN 5.1 (порт AWG по умолчанию — рекомендуется)' },
  { port: 3478, proto: 'udp', note: 'STUN / WebRTC звонки (отлично проходит мобильные сети)' },
  { port: 4433, proto: 'udp', note: 'AWG (маскировка под QUIC)' }
];

const PANEL_CANDIDATES = [3080, 8880, 9443, 8080, 8443, 2053, 2083, 2087, 2096, 3090, 8090, 9080, 10443];
const AWG_CANDIDATES = [4500, 55424, 500, 3478, 4433, 2408, 51820, 51821, 55120, 8854, 1701, 4198, 5279];

function sh(bin: string, args: string[], timeout = 6000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 1024 * 512 }, (err, stdout) => {
      if (err) return reject(err);
      resolve(stdout.toString());
    });
  });
}

function isLocalhostAddr(addr: string): boolean {
  const a = addr.replace(/^\[|\]$/g, '').split('%')[0];
  return a === '127.0.0.1' || a === '::1' || a.startsWith('127.');
}

// Парсинг `ss -tulnp`
export async function getListeningPorts(): Promise<ListeningPort[]> {
  const list: ListeningPort[] = [];
  const seen = new Set<string>();
  try {
    const out = await sh('ss', ['-tulnp']);
    for (const line of out.split('\n').slice(1)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const cols = trimmed.split(/\s+/);
      if (cols.length < 5) continue;
      const netid = cols[0].toLowerCase();
      if (!netid.startsWith('tcp') && !netid.startsWith('udp')) continue;
      const proto: 'tcp' | 'udp' = netid.startsWith('udp') ? 'udp' : 'tcp';
      const local = cols[4];
      const lastColon = local.lastIndexOf(':');
      if (lastColon < 0) continue;
      const addr = local.slice(0, lastColon);
      const port = parseInt(local.slice(lastColon + 1), 10);
      if (!port || Number.isNaN(port)) continue;

      const rest = cols.slice(6).join(' ');
      const procMatch = rest.match(/\(\("([^"]+)",pid=(\d+)/);
      const processName = procMatch ? procMatch[1] : '';
      const pid = procMatch ? parseInt(procMatch[2], 10) : null;
      const scope: 'external' | 'localhost' = isLocalhostAddr(addr) ? 'localhost' : 'external';

      const key = `${proto}:${port}:${scope}`;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push({ proto, port, address: addr, scope, process: processName, pid });
    }
  } catch {
    // Fallback для сред без ss (например, Windows / контейнеры)
  }
  return list.sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
}

interface FirewallInfo {
  type: 'ufw' | 'iptables' | 'none';
  defaultPolicy: string;
  active: boolean;
  allowed: Set<string>;
  denied: Set<string>;
}

async function inspectFirewall(): Promise<FirewallInfo> {
  const allowed = new Set<string>();
  const denied = new Set<string>();

  // 1. Проверяем UFW
  try {
    const out = await sh('ufw', ['status', 'verbose']);
    if (/Status:\s*active/i.test(out)) {
      const defMatch = out.match(/Default:\s*(\w+)\s*\(incoming\)/i);
      const defaultPolicy = (defMatch?.[1] || 'deny').toUpperCase();
      for (const line of out.split('\n')) {
        const m = line.match(/^(\d+)(?:\/(tcp|udp))?\s+(ALLOW|DENY|REJECT)\s+IN/i);
        if (!m) continue;
        const p = m[1];
        const proto = m[2]?.toLowerCase();
        const act = m[3].toUpperCase();
        const target = act === 'ALLOW' ? allowed : denied;
        if (proto) target.add(`${proto}:${p}`);
        else {
          target.add(`tcp:${p}`);
          target.add(`udp:${p}`);
        }
      }
      return { type: 'ufw', defaultPolicy, active: true, allowed, denied };
    }
  } catch { /* ufw не установлен */ }

  // 2. Проверяем iptables INPUT
  try {
    const out = await sh('iptables', ['-S', 'INPUT']);
    let defaultPolicy = 'ACCEPT';
    for (const line of out.split('\n')) {
      const pol = line.match(/^-P INPUT (\w+)/);
      if (pol) defaultPolicy = pol[1].toUpperCase();
      const rule = line.match(/-p\s+(tcp|udp)\b.*--dport\s+(\d+)\b.*-j\s+(ACCEPT|DROP|REJECT)/);
      if (rule) {
        const key = `${rule[1]}:${rule[2]}`;
        if (rule[3] === 'ACCEPT') allowed.add(key);
        else denied.add(key);
      }
    }
    const active = defaultPolicy !== 'ACCEPT' || denied.size > 0;
    return { type: 'iptables', defaultPolicy, active, allowed, denied };
  } catch { /* iptables недоступен */ }

  return { type: 'none', defaultPolicy: 'ACCEPT', active: false, allowed, denied };
}

function probeLocalTcp(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(true)); // порт занят
    srv.once('listening', () => {
      srv.close(() => resolve(false)); // порт свободен
    });
    try {
      srv.listen(port, '0.0.0.0');
    } catch {
      resolve(true);
    }
  });
}

function evaluateFirewall(fw: FirewallInfo, proto: 'tcp' | 'udp', port: number): { blocked: boolean; label: string } {
  const key = `${proto}:${port}`;
  if (fw.denied.has(key)) return { blocked: true, label: `${fw.type}: заблокирован` };
  if (fw.allowed.has(key)) return { blocked: false, label: `${fw.type}: разрешён` };
  if (fw.active && fw.defaultPolicy !== 'ACCEPT' && fw.defaultPolicy !== 'ALLOW') {
    return { blocked: true, label: `${fw.type}: закрыт (политика ${fw.defaultPolicy})` };
  }
  return { blocked: false, label: fw.type === 'none' ? 'нет ограничений' : `${fw.type}: открыт (${fw.defaultPolicy})` };
}

/**
 * Парсит пользовательский ввод портов: "80,443,3000-3010,51820/udp"
 */
export function parsePortSpec(spec: string, defaultProto: 'tcp' | 'udp' | 'both' = 'both'): { port: number; proto: 'tcp' | 'udp' }[] {
  const result: { port: number; proto: 'tcp' | 'udp' }[] = [];
  const seen = new Set<string>();
  const add = (port: number, proto: 'tcp' | 'udp') => {
    if (port < 1 || port > 65535) return;
    const k = `${proto}:${port}`;
    if (seen.has(k)) return;
    seen.add(k);
    result.push({ port, proto });
  };

  for (const raw of spec.split(/[\s,;]+/).filter(Boolean)) {
    const [rangePart, protoPart] = raw.toLowerCase().split('/');
    const protos: ('tcp' | 'udp')[] =
      protoPart === 'tcp' ? ['tcp'] :
      protoPart === 'udp' ? ['udp'] :
      defaultProto === 'both' ? ['tcp', 'udp'] : [defaultProto];

    if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-');
      const a = parseInt(aStr, 10);
      const b = parseInt(bStr, 10);
      if (a > 0 && b >= a) {
        const end = Math.min(b, a + 100); // защита от слишком больших диапазонов
        for (let p = a; p <= end; p++) {
          for (const pr of protos) add(p, pr);
        }
      }
    } else {
      const p = parseInt(rangePart, 10);
      if (p > 0) {
        for (const pr of protos) add(p, pr);
      }
    }
  }
  return result.slice(0, 200);
}

export async function scanPorts(
  customTargets?: { port: number; proto: 'tcp' | 'udp'; note?: string }[]
): Promise<PortScanReport> {
  const [listening, fw] = await Promise.all([getListeningPorts(), inspectFirewall()]);

  const busyMap = new Map<string, ListeningPort>();
  for (const item of listening) {
    const k = `${item.proto}:${item.port}`;
    // Приоритет внешнему биндингу, если порт слушается и на localhost, и на 0.0.0.0
    if (!busyMap.has(k) || item.scope === 'external') {
      busyMap.set(k, item);
    }
  }

  const targets = customTargets && customTargets.length ? customTargets : COMMON_SCAN_PORTS;
  const scanned: PortScanItem[] = [];

  for (const t of targets) {
    const k = `${t.proto}:${t.port}`;
    const busy = busyMap.get(k);
    const fwEval = evaluateFirewall(fw, t.proto, t.port);

    if (busy) {
      scanned.push({
        port: t.port,
        proto: t.proto,
        status: 'busy',
        scope: busy.scope,
        process: busy.process || 'system',
        pid: busy.pid,
        firewall: fwEval.label,
        note: t.note
      });
      continue;
    }

    // Если ss не вернул список (например, не-Linux), пробуем TCP probe
    if (listening.length === 0 && t.proto === 'tcp') {
      const occupied = await probeLocalTcp(t.port);
      if (occupied) {
        scanned.push({
          port: t.port,
          proto: t.proto,
          status: 'busy',
          scope: 'external',
          process: 'unknown',
          firewall: fwEval.label,
          note: t.note
        });
        continue;
      }
    }

    scanned.push({
      port: t.port,
      proto: t.proto,
      status: fwEval.blocked ? 'closed' : 'open',
      firewall: fwEval.label,
      note: t.note
    });
  }

  const recommendedPanelPorts = PANEL_CANDIDATES.filter((p) => !busyMap.has(`tcp:${p}`)).slice(0, 5);
  const recommendedAwgPorts = AWG_CANDIDATES.filter((p) => !busyMap.has(`udp:${p}`)).slice(0, 5);

  return {
    timestamp: new Date().toISOString(),
    firewall: {
      type: fw.type,
      defaultPolicy: fw.defaultPolicy,
      active: fw.active
    },
    listening,
    scanned,
    recommendedPanelPorts,
    recommendedAwgPorts,
    summary: {
      totalBusyTcp: listening.filter((x) => x.proto === 'tcp').length,
      totalBusyUdp: listening.filter((x) => x.proto === 'udp').length,
      scannedOpen: scanned.filter((x) => x.status === 'open').length,
      scannedBusy: scanned.filter((x) => x.status === 'busy').length,
      scannedClosed: scanned.filter((x) => x.status === 'closed').length
    }
  };
}
