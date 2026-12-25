import { NextRequest } from 'next/server';
import { bootstrap } from '@/lib/awg/bootstrap';
import { guard, isGuardFail, json, err } from '@/lib/awg/api';
import * as store from '@/lib/awg/store';
import * as obf from '@/lib/awg/obfuscation';
import * as awgctl from '@/lib/awg/awgctl';
import {
  generateQuicI1,
  generateDnsI1,
  I1_AMNEZIA_DNS_DEFAULT,
  I1_SIP_INVITE,
  I2_SIP_TRYING
} from '@/lib/awg/quic';
import type { AwgVersion } from '@/lib/awg/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function saveAndApply(actor: string, auditAction: string, details: string) {
  store.persistNow();
  store.audit(auditAction, actor, details);
  return awgctl.applyConfig();
}

export async function POST(req: NextRequest) {
  await bootstrap();
  const g = guard(req, 'server');
  if (isGuardFail(g)) return g;
  const db = store.get();
  const s = db.settings.server;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  // Генерация QUIC I1 по указанному RU SNI домену
  if (body.action === 'gen_quic_i1') {
    const sni = typeof body.sni === 'string' ? body.sni.trim() : '';
    const q = generateQuicI1(sni);
    s.obf.I1 = q.i1;
    s.obf.I2 = '';
    if (s.obf.version === '1.5') s.obf.version = '2.0';
    const applied = await saveAndApply(g.user.username, 'server.obf.quic', `QUIC SNI: ${q.sni}`);
    return json({
      ok: applied.ok,
      obf: s.obf,
      sni: q.sni,
      message: `Сгенерирован и применён QUIC v1 Initial (SNI: ${q.sni})`
    });
  }

  // Применить готовую CPS-маску (RU QUIC SNI, RU DNS, Amnezia DNS 5.1, или SIP UDP)
  if (body.action === 'mask_preset') {
    const mask = String(body.mask || 'quic_sni');
    const sniArg = typeof body.sni === 'string' ? body.sni : undefined;
    if (s.obf.version === '1.5') s.obf.version = '2.0';

    if (mask === 'sip') {
      s.obf.I1 = I1_SIP_INVITE;
      s.obf.I2 = I2_SIP_TRYING;
      const applied = await saveAndApply(g.user.username, 'server.obf.mask', 'SIP INVITE + 100 Trying');
      return json({ ok: applied.ok, obf: s.obf, message: 'Применена на сервере CPS-маскировка SIP (I1 + I2)' });
    }
    if (mask === 'dns_ru') {
      const d = generateDnsI1(sniArg || 'ya.ru');
      s.obf.I1 = d.i1;
      s.obf.I2 = '';
      const applied = await saveAndApply(g.user.username, 'server.obf.mask', `DNS RU: ${d.domain}`);
      return json({ ok: applied.ok, obf: s.obf, sni: d.domain, message: `Применена DNS-маскировка под ${d.domain} (формат Amnezia 5.1)` });
    }
    if (mask === 'amnezia_dns' || mask === 'quic_static') {
      s.obf.I1 = I1_AMNEZIA_DNS_DEFAULT;
      s.obf.I2 = '';
      const applied = await saveAndApply(g.user.username, 'server.obf.mask', 'AmneziaVPN 5.1 Default DNS');
      return json({ ok: applied.ok, obf: s.obf, message: 'Применена стандартная сигнатура AmneziaVPN 5.1.1.10' });
    }

    const q = generateQuicI1(sniArg);
    s.obf.I1 = q.i1;
    s.obf.I2 = '';
    const applied = await saveAndApply(g.user.username, 'server.obf.mask', `QUIC SNI: ${q.sni}`);
    return json({ ok: applied.ok, obf: s.obf, sni: q.sni, message: `Сгенерирован и применён QUIC v1 Initial (SNI: ${q.sni})` });
  }

  // Случайные таймеры AWG 3.0 / 3.1
  if (body.action === 'randomize_awg3') {
    if (s.obf.version !== '3.0' && s.obf.version !== '3.1') s.obf.version = '3.1';
    Object.assign(s.obf, obf.randomAwg3Timers());
    const applied = await saveAndApply(g.user.username, 'server.obf.awg3_timers', `AWG ${s.obf.version}`);
    return json({ ok: applied.ok, obf: s.obf, message: `Таймеры AWG ${s.obf.version} обновлены и применены на сервере` });
  }

  // Смена версии протокола с генерацией нового набора параметров И немедленным перезапуском awg0
  if (body.version && !body.obf) {
    const version = String(body.version);
    if (!['1.5', '2.0', '3.0', '3.1'].includes(version)) return err('Неизвестная версия протокола');
    s.obf = obf.generate(version as AwgVersion, {
      sni: typeof body.sni === 'string' ? body.sni : undefined
    });
    const applied = await saveAndApply(g.user.username, 'server.obf.preset', `AWG ${version}`);
    return json({
      ok: applied.ok,
      obf: s.obf,
      message: `Включён и применён на сервере AmneziaWG ${version}. Скачайте обновлённые конфиги для клиентов!`
    });
  }

  // Случайные пресеты маскировки
  if (body.preset) {
    const preset = String(body.preset);
    const ver: AwgVersion =
      (preset === 'warp_quic_31' || preset === 'warp_sip_31' || preset === 'ru_dns_31') ? '3.1' :
      (preset === 'warp_quic' || preset === 'warp_sip' || preset === 'ru_dns_20') ? '2.0' :
      s.obf.version;
    const maskType =
      (preset === 'warp_sip' || preset === 'warp_sip_31') ? 'sip' :
      (preset === 'ru_dns_20' || preset === 'ru_dns_31') ? 'dns_ru' :
      'quic_sni';
    const o = obf.generate(ver, {
      maskType,
      sni: typeof body.sni === 'string' ? body.sni : undefined
    });
    if (preset === 'light') {
      o.Jc = 3 + Math.floor(Math.random() * 3);
      o.Jmin = 10 + Math.floor(Math.random() * 15);
      o.Jmax = o.Jmin + 30 + Math.floor(Math.random() * 30);
    } else if (preset === 'max') {
      o.Jc = 6 + Math.floor(Math.random() * 4);
      o.Jmin = 30 + Math.floor(Math.random() * 25);
      o.Jmax = Math.min(1279, o.Jmin + 80 + Math.floor(Math.random() * 120));
    } else if (preset.startsWith('warp_') || preset.startsWith('ru_')) {
      o.Jc = 5;
      o.Jmin = 10;
      o.Jmax = 50;
      o.MTU = 1280;
    }
    o.MTU = o.MTU || s.obf.MTU || 1280;
    s.obf = o;
    const applied = await saveAndApply(g.user.username, 'server.obf.randomize', preset);
    const names: Record<string, string> = {
      standard: 'Стандартный (RU QUIC SNI)',
      light: 'Лёгкий (минимальный оверхед)',
      max: 'Максимальная маскировка',
      warp_quic: 'AWG 2.0 RU QUIC SNI',
      warp_sip: 'AWG 2.0 SIP UDP',
      ru_dns_20: 'AWG 2.0 RU DNS (Amnezia 5.1)',
      warp_quic_31: 'AWG 3.1 RU QUIC SNI + RandomTrailers + DisableCookies',
      warp_sip_31: 'AWG 3.1 SIP UDP + RandomTrailers + DisableCookies',
      ru_dns_31: 'AWG 3.1 RU DNS + RandomTrailers + DisableCookies'
    };
    return json({
      ok: applied.ok,
      obf: s.obf,
      message: `Применён пресет «${names[preset] || preset}» на сервере. Обновите конфиги клиентов!`
    });
  }

  // Сохранение отредактированных параметров + автоприменение на awg0
  if (body.obf) {
    const next = { ...s.obf, ...(body.obf as Record<string, unknown>) } as typeof s.obf;
    const errors = obf.validate(next);
    if (errors.length) return err(errors.join('; '));
    s.obf = next;
    const applied = await saveAndApply(g.user.username, 'server.obf.save', `AWG ${s.obf.version}`);
    return json({
      ok: applied.ok,
      obf: s.obf,
      message: applied.ok ? 'Параметры обфускации сохранены и применены на сервере' : applied.message
    });
  }

  return err('Нечего сохранять');
}
