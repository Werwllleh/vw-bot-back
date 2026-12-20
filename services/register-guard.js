import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const baseDisposableDomains = require('disposable-email-domains');

// Дополнительный список популярных в РФ и новых одноразовых почтовых доменов
const EXTRA_DISPOSABLE_DOMAINS = [
  'tempmail.com',
  'tempmail.net',
  'tempmail.org',
  'tempmail.ru',
  'tempmail.io',
  'tempmail.dev',
  'tempmail.plus',
  'tempmail.email',
  'tempmail.ninja',
  'tempmailo.com',
  'tempmailaddress.com',
  'temp-mail.com',
  'temp-mail.ru',
  'temp-mail.org',
  'temp-mail.io',
  'temp-mail.net',
  'temp-mail.de',
  'tempinbox.com',
  'mail-temp.com',
  'dropmail.me',
  '1secmail.com',
  '1secmail.org',
  '1secmail.net',
  '10minutemail.com',
  '10minutemail.net',
  '10minutemail.org',
  '10minutemail.ru',
  '10minmail.com',
  'minutemailbox.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamail.info',
  'guerrillamail.biz',
  'guerrillamail.de',
  'sharklasers.com',
  'grr.la',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
  'mailinator.com',
  'mail.tm',
  'mail.gw',
  'mohmal.com',
  'trashmail.com',
  'trashmail.net',
  'trashmail.org',
  'trashmail.de',
  'dispostable.com',
  'fakemail.net',
  'tmailor.com',
  'moakt.cc',
  'moakt.co',
  'moakt.ws',
  'emailondeck.com',
  'inboxbear.com',
  'getnada.com',
  'nada.email',
  'maildrop.cc',
  'mintemail.com',
  'mytemp.email',
  'throwawaymail.com',
  'tempail.com',
  'crazymailing.com',
  'fakermail.com',
  'mailnesia.com',
  'mailcatch.com',
  'mailsac.com',
  'harakirimail.com',
  'tempr.email',
  'discard.email',
  'spambog.com',
  'spambog.ru',
  'wegwerfmail.de',
  'byom.de',
  'linshi-email.com',
  'emailfake.com',
  'generator.email',
  'inboxes.com',
  'mailpoof.com',
  'internxt.com',
  'tempmail.co',
  'mailtemp.net',
  'tempmailbox.net',
  'fakemailgenerator.com',
  'armyspy.com',
  'cuvox.de',
  'dayrep.com',
  'einrot.com',
  'fleckens.hu',
  'gustr.com',
  'jourrapide.com',
  'rhyta.com',
  'superrito.com',
  'teleworm.us',
];

const DISPOSABLE_SET = new Set([
  ...baseDisposableDomains.map((d) => String(d).toLowerCase().trim()),
  ...EXTRA_DISPOSABLE_DOMAINS,
]);

// Настройки невидимого PoW + timing-защиты
const CHALLENGE_TTL_MS = 15 * 60 * 1000; // 15 минут
const MIN_FILL_TIME_MS = 2500;           // минимум 2.5 сек на заполнение формы
const POW_DIFFICULTY_BITS = 14;          // ~16k хэшей (~40–120мс в браузере)

// Хранилище использованных nonce (защита от replay)
const usedNonces = new Map();

function pruneUsedNonces(now) {
  for (const [nonce, expiresAt] of usedNonces.entries()) {
    if (expiresAt <= now) {
      usedNonces.delete(nonce);
    }
  }
}

function getHmacSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  return secret;
}

function signPayload(payloadB64) {
  return crypto
    .createHmac('sha256', getHmacSecret())
    .update(`reg-challenge:${payloadB64}`)
    .digest('base64url');
}

function hasLeadingZeroBits(buffer, bits) {
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;

  for (let i = 0; i < fullBytes; i += 1) {
    if (buffer[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((buffer[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

/**
 * Выдаёт подписанный одноразовый challenge для невидимой защиты регистрации.
 */
export function issueRegisterChallenge() {
  const payload = {
    n: crypto.randomBytes(16).toString('hex'),
    ts: Date.now(),
    d: POW_DIFFICULTY_BITS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(payloadB64);

  return {
    token: `${payloadB64}.${sig}`,
    difficulty: POW_DIFFICULTY_BITS,
    minDelayMs: MIN_FILL_TIME_MS,
  };
}

/**
 * Проверяет honeypot, HMAC-подпись, TTL, минимальное время заполнения,
 * одноразовость nonce и SHA-256 Proof-of-Work.
 */
export function verifyRegisterChallenge({ token, solution, honeypot }) {
  if (typeof honeypot === 'string' && honeypot.trim().length > 0) {
    return { ok: false, code: 'BOT_DETECTED', message: 'Не удалось пройти проверку безопасности' };
  }

  if (typeof token !== 'string' || !token.includes('.')) {
    return { ok: false, code: 'MISSING_CHALLENGE', message: 'Обновите страницу и попробуйте снова' };
  }

  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) {
    return { ok: false, code: 'INVALID_CHALLENGE', message: 'Обновите страницу и попробуйте снова' };
  }

  const expectedSig = signPayload(payloadB64);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, code: 'INVALID_SIGNATURE', message: 'Недействительный токен проверки, обновите страницу' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, code: 'INVALID_PAYLOAD', message: 'Обновите страницу и попробуйте снова' };
  }

  const now = Date.now();
  pruneUsedNonces(now);

  const ageMs = now - Number(payload.ts || 0);
  if (ageMs < 0 || ageMs > CHALLENGE_TTL_MS) {
    return { ok: false, code: 'CHALLENGE_EXPIRED', message: 'Сессия формы истекла, попробуйте ещё раз' };
  }

  if (ageMs < MIN_FILL_TIME_MS) {
    return { ok: false, code: 'TOO_FAST', message: 'Пожалуйста, подождите пару секунд и повторите отправку' };
  }

  if (!payload.n || usedNonces.has(payload.n)) {
    return { ok: false, code: 'CHALLENGE_REPLAYED', message: 'Токен проверки уже использован, попробуйте ещё раз' };
  }

  const solStr = solution !== undefined && solution !== null ? String(solution).trim() : '';
  if (!solStr || solStr.length > 64) {
    return { ok: false, code: 'MISSING_POW', message: 'Не пройдена проверка браузера, обновите страницу' };
  }

  const difficulty = Math.max(8, Math.min(20, Number(payload.d) || POW_DIFFICULTY_BITS));
  const hash = crypto.createHash('sha256').update(`${token}:${solStr}`).digest();
  if (!hasLeadingZeroBits(hash, difficulty)) {
    return { ok: false, code: 'INVALID_POW', message: 'Не пройдена проверка браузера, попробуйте ещё раз' };
  }

  // Помечаем nonce использованным до окончания его TTL
  usedNonces.set(payload.n, Number(payload.ts) + CHALLENGE_TTL_MS);

  return { ok: true };
}

/**
 * Проверяет, относится ли домен email (или любой его родительский домен)
 * к базе одноразовых почтовых сервисов.
 */
export function isDisposableEmail(email) {
  const domain = String(email || '').trim().toLowerCase().split('@')[1];
  if (!domain) return true;

  const parts = domain.split('.');
  if (parts.length < 2) return true;

  for (let i = 0; i <= parts.length - 2; i += 1) {
    const candidate = parts.slice(i).join('.');
    if (DISPOSABLE_SET.has(candidate)) {
      return true;
    }
  }
  return false;
}

/**
 * Проверяет наличие MX-записей (с fallback на A-запись) для домена email.
 * При сетевом таймауте DNS срабатывает fail-open, чтобы не блокировать реальных пользователей.
 */
export async function verifyEmailDomainMx(email, timeoutMs = 2500) {
  const domain = String(email || '').trim().toLowerCase().split('@')[1];
  if (!domain) return { ok: false, reason: 'NO_DOMAIN' };

  const lookup = async () => {
    try {
      const mx = await dns.resolveMx(domain);
      if (Array.isArray(mx) && mx.length > 0) {
        return { ok: true };
      }
    } catch (err) {
      if (err?.code === 'ENOTFOUND' || err?.code === 'ENODATA' || err?.code === 'NXDOMAIN') {
        // Fallback: некоторые почтовые домены принимают почту по A-записи
        try {
          const a = await dns.resolve4(domain);
          if (Array.isArray(a) && a.length > 0) {
            return { ok: true };
          }
        } catch {
          return { ok: false, reason: 'NO_MX_OR_A' };
        }
        return { ok: false, reason: 'NO_MX' };
      }
      // Временная ошибка DNS (EAI_AGAIN / SERVFAIL / ETIMEOUT) → fail-open
      return { ok: true, skipped: true };
    }
    return { ok: false, reason: 'EMPTY_MX' };
  };

  let timer;
  const timeoutPromise = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: true, skipped: true }), timeoutMs);
  });

  try {
    return await Promise.race([lookup(), timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}
