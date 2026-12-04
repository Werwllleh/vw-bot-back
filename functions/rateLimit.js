import rateLimit from 'express-rate-limit';

// Строгий лимитер для аутентификации (логин/refresh) — защита от брутфорса.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 минут
  max: 30,                  // не более 30 запросов с IP за окно
  standardHeaders: true,
  legacyHeaders: false,
  message: {error: 'Слишком много запросов, попробуйте позже'},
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
