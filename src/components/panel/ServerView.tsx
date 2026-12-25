'use client';

// ============================================
// ServerView.tsx — настройки сервера, обфускация AWG (QUIC SNI / SIP) и сканер портов
// ============================================
import { useCallback, useEffect, useState } from 'react';
import {
  Server, Shuffle, Save, RotateCw, Play, KeyRound, Eye, Loader2,
  ShieldCheck, FileCode2, Radar, Sparkles, CheckCircle2, XCircle, AlertTriangle
} from 'lucide-react';
import { Card, CardHead, Btn, Field, inputCls, Toggle, CopyBtn, Badge, Spinner } from './bits';
import { api, type PanelState, type Obf } from '@/lib/awg/client';

type Toast = (m: string, t?: 'success' | 'error' | 'info') => void;

interface ListeningPort {
  proto: 'tcp' | 'udp';
  port: number;
  address: string;
  scope: 'external' | 'localhost';
  process: string;
  pid: number | null;
}

interface PortScanItem {
  port: number;
  proto: 'tcp' | 'udp';
  status: 'busy' | 'open' | 'closed';
  scope?: 'external' | 'localhost';
  process?: string;
  pid?: number | null;
  firewall?: string;
  note?: string;
}

interface PortScanReport {
  timestamp: string;
  firewall: { type: 'ufw' | 'iptables' | 'none'; defaultPolicy: string; active: boolean };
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

const OBF_COMMON: { key: keyof Obf; label: string; hint: string }[] = [
  { key: 'Jc', label: 'Jc', hint: 'мусорные пакеты, 1..128 (рек. 4..8)' },
  { key: 'Jmin', label: 'Jmin', hint: 'мин. размер мусора, < 1280 (рек. 10)' },
  { key: 'Jmax', label: 'Jmax', hint: 'макс. размер мусора, > Jmin (рек. 50)' },
  { key: 'S1', label: 'S1', hint: 'префикс Init, 0..1132' },
  { key: 'S2', label: 'S2', hint: 'префикс Response, 0..1188, S1+56≠S2' }
];

const OBF_V2: { key: keyof Obf; label: string; hint: string }[] = [
  { key: 'S3', label: 'S3', hint: 'префикс Cookie (2.0+)' },
  { key: 'S4', label: 'S4', hint: 'префикс Transport (2.0+)' },
  { key: 'I1', label: 'I1', hint: 'CPS-сигнатура 1 (QUIC Initial / SIP)' },
  { key: 'I2', label: 'I2', hint: 'CPS-сигнатура 2 (опц. / SIP 100 Trying)' },
  { key: 'I3', label: 'I3', hint: 'CPS-сигнатура 3 (опц.)' },
  { key: 'I4', label: 'I4', hint: 'CPS-сигнатура 4 (опц.)' },
  { key: 'I5', label: 'I5', hint: 'CPS-сигнатура 5 (опц.)' }
];

const OBF_V31: { key: keyof Obf; label: string; hint: string }[] = [
  { key: 'HeaderProtectionKey', label: 'HeaderProtectionKey', hint: '32 байта base64 — шифрование заголовков' },
  { key: 'ContentPaddingAddition', label: 'ContentPaddingAddition', hint: 'паддинг содержимого, напр. 8-64' },
  { key: 'RekeyAfterTime', label: 'RekeyAfterTime', hint: 'таймер ререйза (опц.)' },
  { key: 'RekeyTimeout', label: 'RekeyTimeout', hint: 'таймаут ререйза (опц.)' },
  { key: 'RejectAfterTime', label: 'RejectAfterTime', hint: 'предел жизни сессии (опц.)' },
  { key: 'KeepaliveTimeout', label: 'KeepaliveTimeout', hint: 'таймаут keepalive (опц.)' },
  { key: 'MaxHandshakeAttempts', label: 'MaxHandshakeAttempts', hint: 'попытки handshake (опц.)' }
];

export default function ServerView({ state, setState, toast }: { state: PanelState | null; setState: (s: PanelState) => void; toast: Toast }) {
  const [form, setForm] = useState<PanelState['server'] | null>(null);
  const [obf, setObf] = useState<Obf | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [confText, setConfText] = useState('');
  const [showConf, setShowConf] = useState(false);
  const [sniDomain, setSniDomain] = useState('ya.ru');

  // Состояние сканера портов
  const [portReport, setPortReport] = useState<PortScanReport | null>(null);
  const [portSpec, setPortSpec] = useState('');
  const [portProto, setPortProto] = useState<'both' | 'tcp' | 'udp'>('both');
  const [portTab, setPortTab] = useState<'all' | 'busy' | 'open' | 'closed' | 'listening'>('all');

  const loadConf = useCallback(async () => {
    try {
      const r = await api<{ conf: string }>('/api/server/conf');
      setConfText(r.conf);
    } catch (e) { toast((e as Error).message, 'error'); }
  }, [toast]);

  const runPortScan = useCallback(async (spec = '', proto: 'both' | 'tcp' | 'udp' = 'both') => {
    setBusy('ports');
    try {
      const r = spec.trim()
        ? await api<PortScanReport>('/api/server/ports', { json: { spec, proto } })
        : await api<PortScanReport>('/api/server/ports');
      setPortReport(r);
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }, [toast]);

  useEffect(() => {
    if (state && !form) {
      setForm({ ...state.server });
      setObf({ ...state.server.obf });
    }
  }, [state, form]);

  useEffect(() => {
    void runPortScan();
  }, [runPortScan]);

  const saveSettings = async () => {
    if (!form) return;
    setBusy('settings');
    try {
      const r = await api<{ server: PanelState['server'] }>('/api/server/settings', {
        json: {
          iface: form.iface, wanIface: form.wanIface, endpoint: form.endpoint, port: form.port,
          subnet: form.subnet, serverIp: form.serverIp, dns: form.dns, keepalive: form.keepalive,
          autoDisableLimit: form.autoDisableLimit, autoDisableExpired: form.autoDisableExpired
        }
      });
      const next = { ...state!, server: r.server };
      setState(next);
      setForm({ ...r.server });
      setObf({ ...r.server.obf });
      toast('Настройки сервера сохранены');
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const changeVersion = async (version: string) => {
    setBusy('version');
    try {
      const r = await api<{ obf: Obf; message: string }>('/api/server/obf', { json: { version } });
      setObf(r.obf);
      setForm((f) => f ? { ...f, obf: r.obf } : f);
      toast(r.message);
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const randomize = async (preset: string) => {
    setBusy('rnd');
    try {
      const r = await api<{ obf: Obf; message: string }>('/api/server/obf', { json: { preset, sni: sniDomain } });
      setObf(r.obf);
      setForm((f) => f ? { ...f, obf: r.obf } : f);
      toast(r.message);
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const genMask = async (mask: 'quic_sni' | 'dns_ru' | 'amnezia_dns' | 'sip') => {
    setBusy('mask');
    try {
      const r = await api<{ obf: Obf; message: string }>('/api/server/obf', {
        json: { action: 'mask_preset', mask, sni: sniDomain }
      });
      setObf(r.obf);
      setForm((f) => f ? { ...f, obf: r.obf } : f);
      toast(r.message);
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const randomizeAwg3 = async () => {
    setBusy('awg3');
    try {
      const r = await api<{ obf: Obf; message: string }>('/api/server/obf', { json: { action: 'randomize_awg3' } });
      setObf(r.obf);
      setForm((f) => f ? { ...f, obf: r.obf } : f);
      toast(r.message);
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const saveObf = async () => {
    if (!obf) return;
    setBusy('obf');
    try {
      const r = await api<{ obf: Obf; message: string }>('/api/server/obf', { json: { obf } });
      setObf(r.obf);
      toast(r.message);
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const apply = async () => {
    setBusy('apply');
    try {
      const r = await api<{ ok: boolean; message: string; demo?: boolean }>('/api/server/apply', { json: {} });
      toast(r.message, r.ok ? 'success' : 'error');
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const restart = async () => {
    setBusy('restart');
    try {
      const r = await api<{ ok: boolean; message: string; demo?: boolean }>('/api/server/restart', { json: {} });
      toast(r.message, r.ok ? 'success' : 'info');
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  const rotServerKeys = async () => {
    if (!confirm('Заменить ключи сервера? Все клиенты должны будут импортировать новые конфиги!')) return;
    setBusy('rot');
    try {
      const r = await api<{ message: string; server: PanelState['server'] }>('/api/server/settings', { json: { rotKeys: true } });
      setForm({ ...r.server });
      setState({ ...state!, server: r.server });
      toast(r.message, 'info');
      void loadConf();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(''); }
  };

  if (!form || !obf) return <div className="py-20 flex justify-center"><Spinner className="w-6 h-6" /></div>;

  const H = (k: 'H1' | 'H2' | 'H3' | 'H4', label: string) => (
    <Field key={k} label={label} hint="уникальный магический заголовок">
      <input className={inputCls + ' font-mono'} value={String(obf[k] ?? '')}
        onChange={(e) => setObf({ ...obf, [k]: e.target.value })} />
    </Field>
  );

  const filteredScanned = (portReport?.scanned || []).filter((item) => {
    if (portTab === 'all') return true;
    return item.status === portTab;
  });

  return (
    <div className="space-y-4">
      {/* ===== Параметры интерфейса ===== */}
      <Card>
        <CardHead title="Параметры интерфейса" icon={<Server className="w-4 h-4" />}
          sub={state?.runtime?.toolVersion ? `утилиты: ${state.runtime.toolVersion}` : 'утилиты AWG не найдены (режим конфигуратора)'}
          right={<Badge tone={state?.runtime?.ifaceUp ? 'green' : 'red'}>{form.iface} {state?.runtime?.ifaceUp ? 'активен' : 'остановлен'}</Badge>} />
        <div className="p-4 grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Field label="Endpoint (адрес сервера)" hint="выдаётся в конфигах клиентов">
            <input className={inputCls} value={form.endpoint} onChange={(e) => setForm({ ...form, endpoint: e.target.value })} placeholder="1.2.3.4 или vpn.example.com" />
          </Field>
          <Field label="Порт VPN (UDP)" hint="можно выбрать свободный из сканера ниже">
            <input className={inputCls} type="number" value={form.port} onChange={(e) => setForm({ ...form, port: Number(e.target.value) || 0 })} />
          </Field>
          <Field label="DNS для клиентов">
            <input className={inputCls} value={form.dns} onChange={(e) => setForm({ ...form, dns: e.target.value })} />
          </Field>
          <Field label="Интерфейс">
            <input className={inputCls} value={form.iface} onChange={(e) => setForm({ ...form, iface: e.target.value })} />
          </Field>
          <Field label="WAN-интерфейс (NAT)" hint="куда маскировать трафик клиентов">
            <input className={inputCls} value={form.wanIface} onChange={(e) => setForm({ ...form, wanIface: e.target.value })} />
          </Field>
          <Field label="Подсеть VPN">
            <input className={inputCls} value={form.subnet} onChange={(e) => setForm({ ...form, subnet: e.target.value })} />
          </Field>
          <Field label="IP сервера в подсети">
            <input className={inputCls} value={form.serverIp} onChange={(e) => setForm({ ...form, serverIp: e.target.value })} />
          </Field>
          <Field label="PersistentKeepalive, сек">
            <input className={inputCls} type="number" value={form.keepalive} onChange={(e) => setForm({ ...form, keepalive: Number(e.target.value) || 0 })} />
          </Field>
          <div className="flex flex-col gap-2 justify-end">
            <div className="flex items-center justify-between bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
              <span className="text-[12px] text-slate-300">Отключать при истечении</span>
              <Toggle on={form.autoDisableExpired} onChange={() => setForm({ ...form, autoDisableExpired: !form.autoDisableExpired })} />
            </div>
            <div className="flex items-center justify-between bg-slate-950/50 border border-slate-800 rounded-xl px-3 py-2">
              <span className="text-[12px] text-slate-300">Отключать по лимиту</span>
              <Toggle on={form.autoDisableLimit} onChange={() => setForm({ ...form, autoDisableLimit: !form.autoDisableLimit })} />
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 px-4 pb-4">
          <Btn variant="primary" onClick={() => void saveSettings()} disabled={busy === 'settings'}>
            {busy === 'settings' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Сохранить настройки
          </Btn>
          <Btn onClick={() => void apply()} disabled={busy === 'apply'}>
            {busy === 'apply' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />} Применить на сервере
          </Btn>
          <Btn onClick={() => void restart()} disabled={busy === 'restart'}>
            {busy === 'restart' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />} Перезапустить интерфейс
          </Btn>
          <Btn variant="danger" onClick={() => void rotServerKeys()} disabled={busy === 'rot'}>
            {busy === 'rot' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />} Заменить ключи сервера
          </Btn>
        </div>
      </Card>

      {/* ===== Обфускация ===== */}
      <Card>
        <CardHead title="Обфускация AmneziaWG (анти-DPI)" icon={<ShieldCheck className="w-4 h-4" />}
          sub="реальные QUIC v1 SNI / SIP пакеты маскировки (решения из WARP генератора)" right={<Badge tone="green">AWG {obf.version}</Badge>} />

        {/* Выбор версии */}
        <div className="px-4 pt-4 flex flex-wrap items-center gap-2">
          {(['1.5', '2.0', '3.0', '3.1'] as const).map((v) => (
            <button key={v} onClick={() => void changeVersion(v)} disabled={busy === 'version'}
              className={`px-3.5 py-2 rounded-xl text-[12px] font-semibold border transition-colors ${
                obf.version === v ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' : 'bg-slate-950/50 border-slate-800 text-slate-400 hover:text-slate-200'
              }`}>
              AWG {v}{v === '2.0' ? ' (стабильный)' : v === '3.1' ? ' ★ новый' : ''}
            </button>
          ))}
          <span className="text-[11px] text-slate-500 ml-1">— поддержка AWG 1.5, 2.0, 3.0 и нового AWG 3.1 (RandomTrailers, DisableCookies, HeaderProtectionKey)</span>
        </div>

        {/* Генератор QUIC v1 Initial / DNS / SIP (с российскими доменами из белых списков) */}
        <div className="mx-4 mt-4 p-3.5 rounded-xl bg-slate-950/60 border border-slate-800/80 space-y-2.5">
          <div className="flex items-center gap-2 text-[12px] font-semibold text-emerald-300">
            <Sparkles className="w-4 h-4" />
            Генератор CPS-сигнатур I1/I2 (обход ТСПУ / мобильных операторов РФ)
          </div>
          <div className="flex flex-wrap gap-1.5">
            {['ya.ru', 'vk.com', 'ozon.ru', 'gosuslugi.ru', 'sberbank.ru', 'wildberries.ru', 'rutube.ru', 'mail.ru'].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setSniDomain(d)}
                className={`px-2 py-0.5 rounded-md font-mono text-[11px] border transition-colors ${
                  sniDomain === d ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300' : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}>
                {d}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[200px]">
              <Field label="Российский домен для маскировки I1 (НЕ используйте cloudflare!)" hint="пропускается провайдерами РФ на мобильном интернете и Wi-Fi">
                <input className={inputCls + ' font-mono'} value={sniDomain} onChange={(e) => setSniDomain(e.target.value)} placeholder="ya.ru" />
              </Field>
            </div>
            <Btn variant="primary" onClick={() => void genMask('quic_sni')} disabled={busy === 'mask'}>
              {busy === 'mask' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />} QUIC SNI (РФ)
            </Btn>
            <Btn onClick={() => void genMask('dns_ru')} disabled={busy === 'mask'}>DNS РФ (Amnezia 5.1)</Btn>
            <Btn onClick={() => void genMask('amnezia_dns')} disabled={busy === 'mask'}>Amnezia 5.1 Стандарт</Btn>
            <Btn onClick={() => void genMask('sip')} disabled={busy === 'mask'}>SIP UDP (I1+I2)</Btn>
          </div>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {OBF_COMMON.map(({ key, label, hint }) => (
              <Field key={String(key)} label={label} hint={hint}>
                <input className={inputCls + ' font-mono'} value={String(obf[key] ?? '')}
                  onChange={(e) => setObf({ ...obf, [key]: e.target.value } as Obf)} />
              </Field>
            ))}
          </div>

          <div>
            <p className="text-[11px] font-semibold text-slate-400 mb-2">Заголовки H1–H4 {obf.version !== '1.5' ? '(диапазоны без пересечений)' : '(уникальные числа)'}</p>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {H('H1', 'H1')}{H('H2', 'H2')}{H('H3', 'H3')}{H('H4', 'H4')}
            </div>
          </div>

          {obf.version !== '1.5' && (
            <div>
              <p className="text-[11px] font-semibold text-slate-400 mb-2">Расширенные параметры 2.0+ (S3/S4, CPS-сигнатуры I1–I5)</p>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                {OBF_V2.map(({ key, label, hint }) => (
                  <Field key={String(key)} label={label} hint={hint}>
                    <input className={inputCls + ' font-mono'} value={String(obf[key] ?? '')}
                      onChange={(e) => setObf({ ...obf, [key]: e.target.value } as Obf)} />
                  </Field>
                ))}
              </div>
            </div>
          )}

          {(obf.version === '3.0' || obf.version === '3.1') && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-semibold text-slate-400">
                  Механизмы AWG {obf.version} (паддинг содержимого, таймеры{obf.version === '3.1' ? ', шифрование заголовков, RandomTrailers, DisableCookies' : ''})
                </p>
                <Btn onClick={() => void randomizeAwg3()} disabled={busy === 'awg3'}>
                  {busy === 'awg3' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Shuffle className="w-3.5 h-3.5" />} Случайные таймеры 3.0/3.1
                </Btn>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {OBF_V31.filter((f) => obf.version === '3.1' || f.key !== 'HeaderProtectionKey').map(({ key, label, hint }) => (
                  <Field key={String(key)} label={label} hint={hint}>
                    <input className={inputCls + ' font-mono text-[11.5px]'} value={String(obf[key] ?? '')}
                      onChange={(e) => setObf({ ...obf, [key]: e.target.value } as Obf)} />
                  </Field>
                ))}
              </div>
              {obf.version === '3.1' && (
                <div className="grid sm:grid-cols-2 gap-3 pt-1">
                  <div className="flex items-center justify-between bg-slate-950/50 border border-slate-800 rounded-xl px-3.5 py-2.5">
                    <div>
                      <p className="text-[12.5px] font-medium text-slate-200">RandomTrailers = on</p>
                      <p className="text-[10.5px] text-slate-500">Случайный хвост пакетов (AWG 3.1, защита от анализа размеров)</p>
                    </div>
                    <Toggle
                      on={String(obf.RandomTrailers || '').toLowerCase() === 'on' || String(obf.RandomTrailers || '').toLowerCase() === 'true'}
                      onChange={() => setObf({ ...obf, RandomTrailers: String(obf.RandomTrailers || '').toLowerCase() === 'on' ? '' : 'on' })}
                    />
                  </div>
                  <div className="flex items-center justify-between bg-slate-950/50 border border-slate-800 rounded-xl px-3.5 py-2.5">
                    <div>
                      <p className="text-[12.5px] font-medium text-slate-200">DisableCookies = on</p>
                      <p className="text-[10.5px] text-slate-500">Отключает cookie-ответы (AWG 3.1, защита от активного пробинга DPI)</p>
                    </div>
                    <Toggle
                      on={String(obf.DisableCookies || '').toLowerCase() === 'on' || String(obf.DisableCookies || '').toLowerCase() === 'true'}
                      onChange={() => setObf({ ...obf, DisableCookies: String(obf.DisableCookies || '').toLowerCase() === 'on' ? '' : 'on' })}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          <Field label="Доп. строки в конфиг (вручную)" hint="будут добавлены в [Interface] как есть">
            <textarea className={inputCls + ' font-mono text-[12px]'} rows={2} value={obf.extra} onChange={(e) => setObf({ ...obf, extra: e.target.value })} />
          </Field>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Btn variant="primary" onClick={() => void saveObf()} disabled={busy === 'obf'}>
              {busy === 'obf' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Сохранить параметры
            </Btn>
            <Btn onClick={() => void randomize('warp_quic')} disabled={busy === 'rnd'}><Shuffle className="w-3.5 h-3.5" /> AWG 2.0 QUIC</Btn>
            <Btn onClick={() => void randomize('warp_quic_31')} disabled={busy === 'rnd'}><Shuffle className="w-3.5 h-3.5" /> AWG 3.1 QUIC</Btn>
            <Btn onClick={() => void randomize('warp_sip_31')} disabled={busy === 'rnd'}><Shuffle className="w-3.5 h-3.5" /> AWG 3.1 SIP</Btn>
            <Btn onClick={() => void randomize('light')} disabled={busy === 'rnd'}><Shuffle className="w-3.5 h-3.5" /> Лёгкий</Btn>
            <Btn onClick={() => void randomize('max')} disabled={busy === 'rnd'}><Shuffle className="w-3.5 h-3.5" /> Макс.</Btn>
          </div>
        </div>
      </Card>

      {/* ===== Сканер портов сервера ===== */}
      <Card>
        <CardHead title="Сканер портов сервера" icon={<Radar className="w-4 h-4" />}
          sub={portReport ? `фаервол: ${portReport.firewall.type} (${portReport.firewall.defaultPolicy}) • занято TCP: ${portReport.summary.totalBusyTcp}, UDP: ${portReport.summary.totalBusyUdp}` : 'проверка занятых, свободных и закрытых портов'}
          right={
            <Btn onClick={() => void runPortScan(portSpec, portProto)} disabled={busy === 'ports'}>
              {busy === 'ports' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radar className="w-3.5 h-3.5" />} Обновить
            </Btn>
          } />
        <div className="p-4 space-y-4">
          {/* Рекомендуемые свободные порты */}
          {portReport && (
            <div className="grid sm:grid-cols-2 gap-3">
              <div className="bg-slate-950/50 border border-slate-800 rounded-xl p-3">
                <p className="text-[11px] font-semibold text-slate-400 mb-2">Свободные TCP порты для панели:</p>
                <div className="flex flex-wrap gap-1.5">
                  {portReport.recommendedPanelPorts.map((p) => (
                    <span key={p} className="px-2 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 font-mono text-[11.5px]">
                      {p}/TCP
                    </span>
                  ))}
                </div>
              </div>
              <div className="bg-slate-950/50 border border-slate-800 rounded-xl p-3">
                <p className="text-[11px] font-semibold text-slate-400 mb-2">Свободные UDP порты для AWG (клик — выбрать):</p>
                <div className="flex flex-wrap gap-1.5">
                  {portReport.recommendedAwgPorts.map((p) => (
                    <button key={p} type="button"
                      onClick={() => { setForm({ ...form, port: p }); toast(`Выбран порт ${p}/UDP — нажмите «Сохранить настройки» и «Применить»`, 'info'); }}
                      className="px-2 py-1 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 hover:bg-cyan-500/20 font-mono text-[11.5px] transition-colors">
                      {p}/UDP
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Пользовательское сканирование */}
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[220px]">
              <Field label="Проверить свои порты или диапазон" hint="напр. 80, 443, 3000-3010, 51820/udp (пусто = стандартный набор)">
                <input className={inputCls + ' font-mono'} value={portSpec} onChange={(e) => setPortSpec(e.target.value)} placeholder="80, 443, 3080, 51820-51825/udp" />
              </Field>
            </div>
            <div className="w-32">
              <Field label="Протокол">
                <select className={inputCls} value={portProto} onChange={(e) => setPortProto(e.target.value as 'both' | 'tcp' | 'udp')}>
                  <option value="both">TCP + UDP</option>
                  <option value="tcp">Только TCP</option>
                  <option value="udp">Только UDP</option>
                </select>
              </Field>
            </div>
            <Btn variant="primary" onClick={() => void runPortScan(portSpec, portProto)} disabled={busy === 'ports'}>
              {busy === 'ports' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Radar className="w-3.5 h-3.5" />} Сканировать
            </Btn>
          </div>

          {/* Фильтры */}
          {portReport && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ['all', `Все (${portReport.scanned.length})`],
                  ['open', `Свободные (${portReport.summary.scannedOpen})`],
                  ['busy', `Занятые (${portReport.summary.scannedBusy})`],
                  ['closed', `Закрытые (${portReport.summary.scannedClosed})`],
                  ['listening', `Все процессы (${portReport.listening.length})`]
                ] as const).map(([key, label]) => (
                  <button key={key} onClick={() => setPortTab(key)}
                    className={`px-3 py-1.5 rounded-lg text-[11.5px] font-medium border transition-colors ${
                      portTab === key ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300' : 'bg-slate-950/50 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}>
                    {label}
                  </button>
                ))}
              </div>

              <div className="overflow-x-auto max-h-80 overflow-y-auto border border-slate-800 rounded-xl">
                <table className="w-full text-left text-[12px]">
                  <thead className="bg-slate-950/90 text-slate-400 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 font-medium">Порт</th>
                      <th className="px-3 py-2 font-medium">Статус</th>
                      <th className="px-3 py-2 font-medium">Процесс / Адрес</th>
                      <th className="px-3 py-2 font-medium">Фаервол / Заметка</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {portTab === 'listening' ? (
                      portReport.listening.map((p, idx) => (
                        <tr key={`${p.proto}-${p.port}-${idx}`} className="hover:bg-slate-900/40">
                          <td className="px-3 py-2 font-mono text-slate-200">{p.port}/{p.proto.toUpperCase()}</td>
                          <td className="px-3 py-2">
                            <Badge tone={p.scope === 'external' ? 'red' : 'amber'}>
                              {p.scope === 'external' ? 'Занят (внешний)' : 'Занят (localhost)'}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-300">
                            {p.process || 'system'}{p.pid ? ` (pid ${p.pid})` : ''} — {p.address}
                          </td>
                          <td className="px-3 py-2 text-slate-400">{p.scope === 'external' ? 'Доступен снаружи' : 'Только локально'}</td>
                        </tr>
                      ))
                    ) : (
                      filteredScanned.map((item) => (
                        <tr key={`${item.proto}-${item.port}`} className="hover:bg-slate-900/40">
                          <td className="px-3 py-2 font-mono text-slate-200">{item.port}/{item.proto.toUpperCase()}</td>
                          <td className="px-3 py-2">
                            {item.status === 'open' && (
                              <span className="inline-flex items-center gap-1 text-emerald-300"><CheckCircle2 className="w-3.5 h-3.5" /> Свободен</span>
                            )}
                            {item.status === 'busy' && (
                              <span className="inline-flex items-center gap-1 text-rose-300"><XCircle className="w-3.5 h-3.5" /> Занят</span>
                            )}
                            {item.status === 'closed' && (
                              <span className="inline-flex items-center gap-1 text-amber-300"><AlertTriangle className="w-3.5 h-3.5" /> Закрыт</span>
                            )}
                          </td>
                          <td className="px-3 py-2 font-mono text-slate-300">
                            {item.process ? `${item.process}${item.pid ? ` (pid ${item.pid})` : ''}` : '—'}
                          </td>
                          <td className="px-3 py-2 text-slate-400">
                            {[item.note, item.firewall].filter(Boolean).join(' • ')}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      </Card>

      {/* ===== Конфиг сервера ===== */}
      <Card>
        <CardHead title="Серверный конфиг" icon={<FileCode2 className="w-4 h-4" />}
          sub={'/etc/amnezia/amneziawg/' + form.iface + '.conf'}
          right={
            <Btn onClick={() => { setShowConf(!showConf); void loadConf(); }}>
              <Eye className="w-3.5 h-3.5" /> {showConf ? 'Скрыть' : 'Показать'}
            </Btn>
          } />
        {showConf && (
          <div className="p-4 space-y-2">
            <pre className="conf max-h-96 overflow-auto bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-[11.5px] leading-relaxed font-mono text-slate-300">{confText || 'Загрузка…'}</pre>
            <CopyBtn text={confText} label="Копировать серверный конфиг" />
          </div>
        )}
      </Card>
    </div>
  );
}
