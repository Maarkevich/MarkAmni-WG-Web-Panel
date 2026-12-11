import { NextRequest } from 'next/server';
import { bootstrap } from '@/lib/awg/bootstrap';
import { guard, isGuardFail, json, err } from '@/lib/awg/api';
import * as store from '@/lib/awg/store';
import * as obf from '@/lib/awg/obfuscation';
import { generateQuicI1, I1_WARP_QUIC_STATIC, I1_SIP_INVITE, I2_SIP_TRYING } from '@/lib/awg/quic';
import type { AwgVersion } from '@/lib/awg/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  await bootstrap();
  const g = guard(req, 'server');
  if (isGuardFail(g)) return g;
  const db = store.get();
  const s = db.settings.server;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  // Генерация только QUIC I1 по указанному SNI домену (как в warp-generation-config)
  if (body.action === 'gen_quic_i1') {
    const sni = typeof body.sni === 'string' ? body.sni.trim() : '';
    const q = generateQuicI1(sni);
    s.obf.I1 = q.i1;
    s.obf.I2 = '';
    if (s.obf.version === '1.5') s.obf.version = '2.0';
    store.save();
    store.audit('server.obf.quic', g.user.username, `QUIC SNI: ${q.sni}`);
    return json({ ok: true, obf: s.obf, sni: q.sni, message: `Сгенерирован валидный QUIC v1 Initial пакет (SNI: ${q.sni})` });
  }

  // Применить готовую CPS-маску (WARP QUIC v1 или SIP INVITE/Trying)
  if (body.action === 'mask_preset') {
    const mask = String(body.mask || 'quic_sni');
    if (s.obf.version === '1.5') s.obf.version = '2.0';
    if (mask === 'sip') {
      s.obf.I1 = I1_SIP_INVITE;
      s.obf.I2 = I2_SIP_TRYING;
      store.save();
      store.audit('server.obf.mask', g.user.username, 'SIP INVITE + 100 Trying');
      return json({ ok: true, obf: s.obf, message: 'Применена CPS-маскировка SIP (I1 + I2)' });
    }
    if (mask === 'quic_static') {
      s.obf.I1 = I1_WARP_QUIC_STATIC;
      s.obf.I2 = '';
      store.save();
      store.audit('server.obf.mask', g.user.username, 'QUIC v1 Static');
      return json({ ok: true, obf: s.obf, message: 'Применён проверенный QUIC v1 Initial пакет (Вариант 1)' });
    }
    const q = generateQuicI1(typeof body.sni === 'string' ? body.sni : undefined);
    s.obf.I1 = q.i1;
    s.obf.I2 = '';
    store.save();
    store.audit('server.obf.mask', g.user.username, `QUIC SNI: ${q.sni}`);
    return json({ ok: true, obf: s.obf, sni: q.sni, message: `Сгенерирован QUIC v1 Initial (SNI: ${q.sni})` });
  }

  // Случайные таймеры AWG 3.0 / 3.1 (как кнопка «Случайно» в warp-generation-config)
  if (body.action === 'randomize_awg3') {
    if (s.obf.version !== '3.0' && s.obf.version !== '3.1') s.obf.version = '3.1';
    Object.assign(s.obf, obf.randomAwg3Timers());
    store.save();
    store.audit('server.obf.awg3_timers', g.user.username, `AWG ${s.obf.version}`);
    return json({ ok: true, obf: s.obf, message: `Сгенерированы случайные таймеры и паддинг для AWG ${s.obf.version}` });
  }

  // Смена версии протокола с генерацией нового набора параметров
  if (body.version && !body.obf) {
    const version = String(body.version);
    if (!['1.5', '2.0', '3.0', '3.1'].includes(version)) return err('Неизвестная версия протокола');
    s.obf = obf.generate(version as AwgVersion);
    store.save();
    store.audit('server.obf.preset', g.user.username, `AWG ${version}`);
    return json({ ok: true, obf: s.obf, message: `Сгенерирован набор параметров для AmneziaWG ${version}` });
  }

  // Случайные пресеты маскировки: standard / light / max / warp_quic / warp_sip / warp_quic_31 / warp_sip_31
  if (body.preset) {
    const preset = String(body.preset);
    const ver: AwgVersion =
      (preset === 'warp_quic_31' || preset === 'warp_sip_31') ? '3.1' :
      (preset === 'warp_quic' || preset === 'warp_sip') ? '2.0' :
      s.obf.version;
    const isSip = preset === 'warp_sip' || preset === 'warp_sip_31';
    const o = obf.generate(ver, {
      maskType: isSip ? 'sip' : 'quic_sni',
      sni: typeof body.sni === 'string' ? body.sni : undefined
    });
    if (preset === 'light') {
      o.Jc = 3 + Math.floor(Math.random() * 3);
      o.Jmin = 10 + Math.floor(Math.random() * 15);
      o.Jmax = o.Jmin + 30 + Math.floor(Math.random() * 30);
    } else if (preset === 'max') {
      o.Jc = 6 + Math.floor(Math.random() * 5);
      o.Jmin = 40 + Math.floor(Math.random() * 30);
      o.Jmax = Math.min(1279, o.Jmin + 120 + Math.floor(Math.random() * 200));
    } else if (preset.startsWith('warp_')) {
      o.Jc = 6;
      o.Jmin = 10;
      o.Jmax = 50;
      o.MTU = 1280;
    }
    o.MTU = o.MTU || s.obf.MTU || 1280;
    s.obf = o;
    store.save();
    store.audit('server.obf.randomize', g.user.username, preset);
    const names: Record<string, string> = {
      standard: 'Стандартный (QUIC SNI)',
      light: 'Лёгкий (минимальный оверхед)',
      max: 'Максимальная маскировка',
      warp_quic: 'AWG 2.0 QUIC SNI',
      warp_sip: 'AWG 2.0 SIP UDP',
      warp_quic_31: 'AWG 3.1 QUIC SNI + RandomTrailers + DisableCookies',
      warp_sip_31: 'AWG 3.1 SIP UDP + RandomTrailers + DisableCookies'
    };
    return json({ ok: true, obf: s.obf, message: `Сгенерированы новые параметры (${names[preset] || preset})` });
  }

  // Сохранение отредактированных параметров
  if (body.obf) {
    const next = { ...s.obf, ...(body.obf as Record<string, unknown>) } as typeof s.obf;
    const errors = obf.validate(next);
    if (errors.length) return err(errors.join('; '));
    s.obf = next;
    store.save();
    store.audit('server.obf.save', g.user.username, `AWG ${s.obf.version}`);
    return json({ ok: true, obf: s.obf, message: 'Параметры обфускации сохранены' });
  }

  return err('Нечего сохранять');
}
