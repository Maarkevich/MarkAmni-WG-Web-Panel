import { NextRequest } from 'next/server';
import { bootstrap } from '@/lib/awg/bootstrap';
import { guard, isGuardFail, json, err } from '@/lib/awg/api';
import { scanPorts, parsePortSpec } from '@/lib/awg/ports';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  await bootstrap();
  const g = guard(req, 'server');
  if (isGuardFail(g)) return g;
  const report = await scanPorts();
  return json(report);
}

export async function POST(req: NextRequest) {
  await bootstrap();
  const g = guard(req, 'server');
  if (isGuardFail(g)) return g;
  const body = (await req.json().catch(() => ({}))) as { spec?: string; proto?: 'tcp' | 'udp' | 'both' };
  const spec = String(body.spec || '').trim();
  if (!spec) {
    const report = await scanPorts();
    return json(report);
  }
  const proto = body.proto === 'tcp' || body.proto === 'udp' ? body.proto : 'both';
  const targets = parsePortSpec(spec, proto);
  if (!targets.length) return err('Укажите корректные порты или диапазон (например: 80, 443, 3000-3020, 51820/udp)');
  const report = await scanPorts(targets);
  return json(report);
}
