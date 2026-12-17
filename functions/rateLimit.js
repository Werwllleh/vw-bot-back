import rateLimit from 'express-rate-limit';

// Строгий лимитер для аутентификации (логин/refresh) — защита от брутфорса.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 минут
  max: 30,                  // не более 30 запросов с IP за окно
  standardHeaders: true,
  legacyHeaders: false,
  message: {error: 'Слишком много запросов, попробуйте позже'},
});

// Жёсткий лимитер именно на регистрацию — не более 5 попыток в час с IP.
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 час
  max: 5,                   // не более 5 регистраций с IP за час
  standardHeaders: true,
  legacyHeaders: false,
  message: {error: 'Слишком много попыток регистрации, попробуйте через час'},
});

// Лимитер на выдачу challenge-токенов регистрации.
export const registerChallengeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 минут
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: {error: 'Слишком много запросов, попробуйте позже'},
});

// Лимитер на загрузку изображений — защита диска от спама.
export const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 минут
  max: 30,                  // не более 30 загрузок с IP за 15 минут
  standardHeaders: true,
  legacyHeaders: false,
  message: {message: 'Слишком много загрузок, попробуйте через несколько минут'},
});

// Лимитер на ИИ-генерацию текстов в админке — защита от перерасхода квоты.
export const aiLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 час
  max: 25,                  // не более 25 генераций в час
  standardHeaders: true,
  legacyHeaders: false,
  message: {error: 'Превышен лимит ИИ-генераций (25 в час), попробуйте позже'},
});

// Общий лимитер для остального API.
// Внутренние SSR-запросы Next.js приходят с loopback без X-Forwarded-For,
// а внешний трафик через nginx имеет реальный IP клиента и лимитируется.
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 минута
  max: 120,            // не более 120 запросов с IP в минуту
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    if (req.headers['x-forwarded-for']) return false;
    return req.ip === '127.0.0.1' || req.ip === '::1' || req.ip === '::ffff:127.0.0.1';
  },
  message: {error: 'Слишком много запросов, попробуйте позже'},
});
