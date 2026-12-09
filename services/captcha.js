import {createHmac, randomInt, randomUUID, timingSafeEqual} from 'crypto';
import {SignJWT, jwtVerify} from 'jose';
import sharp from 'sharp';

const getSecret = () => process.env.JWT_SECRET || 'fallback-captcha-secret';
const getSecretBytes = () => new TextEncoder().encode(getSecret());

const CAPTCHA_TTL_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS_PER_TOKEN = 3;
// Без визуально похожих символов (0/O, 1/I/L)
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const consumedTokens = new Map(); // jti -> expiresAtMs
const failedAttempts = new Map(); // jti -> count

const cleanupExpired = () => {
  const now = Date.now();
  for (const [jti, exp] of consumedTokens.entries()) {
    if (exp <= now) {
      consumedTokens.delete(jti);
      failedAttempts.delete(jti);
    }
  }
};

const normalizeCode = (val) => String(val ?? '').trim().toUpperCase();

const hashAnswer = (jti, answer) =>
  createHmac('sha256', getSecret())
    .update(`${jti}:${normalizeCode(answer)}`)
    .digest('hex');

const buildCodeChallenge = (length = 5) => {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += ALPHABET[randomInt(0, ALPHABET.length)];
  }
  return code;
};

const renderCaptchaPngDataUrl = async (code) => {
  const width = 220;
  const height = 64;
  const palette = ['#14213d', '#004e98', '#2b2d42', '#3a0ca3', '#1d3557', '#6a040f'];
  const noisePalette = ['#7b93b8', '#90a4c4', '#6c7a96', '#a3b4cf'];

  const bgLines = Array.from({length: 7}, () => {
    const x1 = randomInt(0, width);
    const y1 = randomInt(0, height);
    const x2 = randomInt(0, width);
    const y2 = randomInt(0, height);
    const cx = randomInt(15, width - 15);
    const cy = randomInt(4, height - 4);
    const stroke = noisePalette[randomInt(0, noisePalette.length)];
    const strokeWidth = (randomInt(12, 24) / 10).toFixed(1);
    return `<path d="M${x1},${y1} Q${cx},${cy} ${x2},${y2}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" opacity="0.55" />`;
  }).join('');

  const dots = Array.from({length: 45}, () => {
    const cx = randomInt(3, width - 3);
    const cy = randomInt(3, height - 3);
    const r = (randomInt(8, 22) / 10).toFixed(1);
    const fill = noisePalette[randomInt(0, noisePalette.length)];
    return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" opacity="0.5" />`;
  }).join('');

  const chars = code.split('');
  const step = 36;
  const charsSvg = chars
    .map((ch, idx) => {
      const x = 22 + idx * step + randomInt(-4, 5);
      const y = 42 + randomInt(-6, 7);
      const rot = randomInt(-22, 23);
      const skew = randomInt(-14, 15);
      const size = randomInt(25, 32);
      const color = palette[randomInt(0, palette.length)];
      return `<text x="${x}" y="${y}" transform="rotate(${rot} ${x} ${y}) skewX(${skew})" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="${size}" font-weight="800" fill="${color}">${ch}</text>`;
    })
    .join('');

  const fgLines = Array.from({length: 3}, () => {
    const x1 = randomInt(0, 35);
    const y1 = randomInt(8, height - 8);
    const x2 = randomInt(width - 35, width);
    const y2 = randomInt(8, height - 8);
    const cx = randomInt(60, width - 60);
    const cy = randomInt(4, height - 4);
    return `<path d="M${x1},${y1} Q${cx},${cy} ${x2},${y2}" fill="none" stroke="#4a628a" stroke-width="1.4" opacity="0.5" />`;
  }).join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#eef3f9"/>
        <stop offset="100%" stop-color="#dde6f2"/>
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#bg)" />
    ${bgLines}${dots}${charsSvg}${fgLines}
  </svg>`;

  const pngBuffer = await sharp(Buffer.from(svg)).png({compressionLevel: 6}).toBuffer();
  return `data:image/png;base64,${pngBuffer.toString('base64')}`;
};

export const createCaptchaChallenge = async (purpose = 'company_attach') => {
  cleanupExpired();
  const code = buildCodeChallenge(5);
  const jti = randomUUID();
  const h = hashAnswer(jti, code);
  const imageDataUrl = await renderCaptchaPngDataUrl(code);

  const captchaToken = await new SignJWT({jti, h, purpose})
    .setProtectedHeader({alg: 'HS256'})
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(getSecretBytes());

  return {
    captchaToken,
    imageDataUrl,
    expiresInSeconds: 300,
  };
};

export const verifyCaptchaChallenge = async (captchaToken, userAnswer, expectedPurpose = 'company_attach') => {
  cleanupExpired();

  if (!captchaToken || typeof captchaToken !== 'string') {
    return {ok: false, error: 'CAPTCHA_REQUIRED'};
  }
  const normalizedAnswer = normalizeCode(userAnswer);
  if (!normalizedAnswer) {
    return {ok: false, error: 'CAPTCHA_REQUIRED'};
  }

  let payload;
  try {
    ({payload} = await jwtVerify(captchaToken, getSecretBytes()));
  } catch {
    return {ok: false, error: 'CAPTCHA_EXPIRED'};
  }

  const {jti, h, purpose} = payload || {};
  if (!jti || !h || purpose !== expectedPurpose) {
    return {ok: false, error: 'CAPTCHA_INVALID'};
  }

  if (consumedTokens.has(jti)) {
    return {ok: false, error: 'CAPTCHA_EXPIRED'};
  }

  const expectedHash = hashAnswer(jti, normalizedAnswer);
  const bufA = Buffer.from(expectedHash, 'hex');
  const bufB = Buffer.from(String(h), 'hex');
  const matches = bufA.length === bufB.length && timingSafeEqual(bufA, bufB);

  if (!matches) {
    const attempts = (failedAttempts.get(jti) || 0) + 1;
    failedAttempts.set(jti, attempts);
    if (attempts >= MAX_ATTEMPTS_PER_TOKEN) {
      consumedTokens.set(jti, Date.now() + CAPTCHA_TTL_MS);
      return {ok: false, error: 'CAPTCHA_EXPIRED'};
    }
    return {ok: false, error: 'CAPTCHA_WRONG'};
  }

  consumedTokens.set(jti, Date.now() + CAPTCHA_TTL_MS);
  failedAttempts.delete(jti);
  return {ok: true};
};
