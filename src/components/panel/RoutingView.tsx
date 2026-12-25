'use client';

// ============================================
// RoutingView.tsx — маршрутизация: режимы, список geoip:ru
// ============================================
import { useCallback, useEffect, useState } from 'react';
import { Globe, RefreshCw, Download, ListTree, Loader2 } from 'lucide-react';
import { Card, CardHead, Btn, Badge, Spinner } from './bits';
import { api, fmtDateTime } from '@/lib/awg/client';

type Toast = (m: string, t?: 'success' | 'error' | 'info') => void;

interface RoutingInfo {
  mode: string;
  ru: { exists: boolean; count: number; bypassCount?: number; updatedAt: string | null };
  modes: Record<string, { title: string; desc: string }>;
}

export default function RoutingView({ state, toast }: { state: PanelState | null; toast: Toast }) {
  const [info, setInfo] = useState<RoutingInfo | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setInfo(await api<RoutingInfo>('/api/routing')); }
    catch (e) { toast((e as Error).message, 'error'); }
  }, [toast]);

  useEffect(() => { void load(); }, [load]);

  const setMode = async (mode: string) => {
    try {
      await api('/api/routing', { json: { mode } });
      await load();
      toast(`Режим по умолчанию: ${info?.modes[mode]?.title || mode}`);
    } catch (e) { toast((e as Error).message, 'error'); }
  };

  const updateRu = async () => {
    setBusy(true);
    try {
      const r = await api<{ message: string }>('/api/routing', { json: { action: 'ru-update' } });
      await load();
      toast(r.message);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };

  if (!info) return <div className="py-20 flex justify-center"><Spinner className="w-6 h-6" /></div>;

  return (
    <div className="space-y-4">
      <Card>
        <CardHead title="Режим маршрутизации для новых клиентов" icon={<Globe className="w-4 h-4" />}
          sub="каждому клиенту можно задать свой режим — это значение по умолчанию" />
        <div className="p-4 grid sm:grid-cols-2 gap-3">
          {Object.entries(info.modes).map(([key, m]) => (
            <button key={key} onClick={() => void setMode(key)}
              className={`text-left p-4 rounded-xl border transition-colors ${
                info.mode === key ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-slate-950/50 border-slate-800 hover:border-slate-600'
              }`}>
              <div className="flex items-center justify-between mb-1">
                <span className={`text-[13px] font-semibold ${info.mode === key ? 'text-emerald-300' : 'text-slate-200'}`}>{m.title}</span>
                {info.mode === key && <Badge tone="green">по умолчанию</Badge>}
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">{m.desc}</p>
            </button>
          ))}
        </div>
      </Card>

      <Card>
        <CardHead title="База подсетей geoip:ru (обход РФ как в KotAWG)" icon={<ListTree className="w-4 h-4" />}
          sub="используется для режима «РФ напрямую, остальное в VPN»"
          right={info.ru.exists ? <Badge tone="green">{info.ru.count.toLocaleString('ru-RU')} подсетей РФ → {info.ru.bypassCount || '—'} маршрутов VPN</Badge> : <Badge tone="red">не загружена</Badge>} />
        <div className="p-4 space-y-3">
          <p className="text-[12px] text-slate-400 leading-relaxed">
            В режиме <strong className="text-slate-200">«РФ напрямую, остальное в VPN»</strong> панель вычитает подсети РФ и локальную домашнюю сеть (<code className="font-mono text-slate-300">192.168.0.0/16</code>, <code className="font-mono text-slate-300">10.0.0.0/8</code>) из полного IPv4-пространства и формирует компактный список <code className="font-mono text-emerald-300">AllowedIPs</code> (~1030 агрегированных маршрутов с защитой сетей Meta Quest, YouTube, Google, ChatGPT, Discord, Steam, Telegram и DNS).
            Благодаря этому российские сайты, банки, Госуслуги и локальный стриминг идут напрямую без VPN, а зарубежные сервисы и онлайн-игры — через туннель даже в обычном приложении AmneziaVPN 5.1!
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Btn variant="primary" onClick={() => void updateRu()} disabled={busy}>
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Обновить список
            </Btn>
            <span className="text-[11px] text-slate-500">
              {info.ru.exists ? <>обновлён: {fmtDateTime(info.ru.updatedAt)}</> : 'список не загружен — клиенты в режиме «ru» получат полный туннель'}
            </span>
          </div>
          <div className="flex items-start gap-2 bg-slate-950/50 border border-slate-800 rounded-xl p-3">
            <Download className="w-4 h-4 text-cyan-400 mt-0.5 shrink-0" />
            <p className="text-[11px] text-slate-500 leading-relaxed">
              Источники: ipverse/ru (GitHub) → ipdeny.com (fallback). На VPS обновление можно автоматизировать cron-задачей
              (см. README раздел «Маршрутизация»).
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
