import { NextRequest } from 'next/server';
import QRCode from 'qrcode';
import { bootstrap } from '@/lib/awg/bootstrap';
import { guard, isGuardFail, json, err } from '@/lib/awg/api';
import * as store from '@/lib/awg/store';
import * as conf from '@/lib/awg/conf';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await bootstrap();
  const g = guard(req, 'clients');
  if (isGuardFail(g)) return g;
  const { id } = await params;
  const db = store.get();
  const c = db.clients.find((x) => x.id === id);
  if (!c) return err('Клиент не найден', 404);

  const text = conf.buildClientConf(db, c);
  const vpn = conf.buildVpnLink(db, c);
  const mihomo = conf.buildMihomoYaml(db, c);

  let qr: string | null = null;
  let qrVpn: string | null = null;
  try {
    qr = await QRCode.toDataURL(text, { errorCorrectionLevel: 'L', margin: 1, width: 520, color: { dark: '#020617', light: '#ffffff' } });
  } catch {
    qr = null;
  }
  try {
    qrVpn = await QRCode.toDataURL(vpn, { errorCorrectionLevel: 'L', margin: 1, width: 520, color: { dark: '#020617', light: '#ffffff' } });
  } catch {
    qrVpn = null;
  }

  const safeName = c.name.replace(/[^\w.-]+/g, '_') || 'awg-client';
  return json({
    conf: text,
    vpn,
    mihomo,
    qr: qr || qrVpn,
    qrVpn,
    qrConf: qr,
    qrTooBig: !qr && !qrVpn,
    filename: `${safeName}.conf`,
    mihomoFilename: `${safeName}-kotawg-mihomo.yaml`,
    version: db.settings.server.obf.version
  });
}
