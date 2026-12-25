import { NextRequest, NextResponse } from 'next/server';
import { bootstrap } from '@/lib/awg/bootstrap';
import { guard, isGuardFail, err } from '@/lib/awg/api';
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

  const format = (req.nextUrl.searchParams.get('format') || 'conf').toLowerCase();
  const safeAscii = c.name.replace(/[^A-Za-z0-9_.-]+/g, '_') || 'awg-client';

  let body = '';
  let ext = 'conf';
  let contentType = 'application/octet-stream';

  if (format === 'vpn') {
    body = conf.buildVpnLink(db, c);
    ext = 'vpn';
    contentType = 'text/plain; charset=utf-8';
  } else if (format === 'yaml' || format === 'mihomo' || format === 'clash') {
    body = conf.buildMihomoYaml(db, c);
    ext = 'yaml';
    contentType = 'application/x-yaml; charset=utf-8';
  } else {
    body = conf.buildClientConf(db, c);
    ext = 'conf';
    contentType = 'application/octet-stream';
  }

  const asciiFilename = `${safeAscii}.${ext}`;
  const utf8Filename = encodeURIComponent(`${c.name}.${ext}`);

  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${asciiFilename}"; filename*=UTF-8''${utf8Filename}`,
      'Cache-Control': 'no-store'
    }
  });
}
