import express from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import {Op} from "sequelize";
import {AuthDataValidator} from "@telegram-auth/server";
import {objectToAuthDataMap} from "@telegram-auth/server/utils";
import {authenticateAccessToken, generateAccessToken, generateRefreshToken, verifyToken} from "../services/auth.js" ;
import {authLimiter, registerChallengeLimiter, registerLimiter} from "../functions/rateLimit.js";
import {
  isDisposableEmail,
  issueRegisterChallenge,
  verifyEmailDomainMx,
  verifyRegisterChallenge,
} from "../services/register-guard.js";
import {Users, Roles, UserRoles, PasswordResetTokens} from "../models.js";
import {ROLES} from "../services/roles.js";
import {randomColor} from "../functions/randomColor.js";
import {logEvent, EVENT_TYPES} from "../services/events.js";
import {sendPasswordResetEmail, isEmailConfigured} from "../services/email.js";


const router = express.Router();

// Базовые опции кук: httpOnly (недоступны из JS → защита от кражи через XSS),
// secure (только по HTTPS), sameSite 'lax' (для корректной передачи при переходе по внешним ссылкам).
const baseCookieOptions = {
  domain: process.env.URL_COOKIE_DOMAIN,
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
};

const refreshCookieOptions = {
  ...baseCookieOptions,
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 дней для бесшовной долгой сессии
};

const accessCookieOptions = {
  ...baseCookieOptions,
  maxAge: 60 * 60 * 1000, // 1 час
};

// Клиентский маркер сессии (не-httpOnly, без секрета), синхронизированный с refreshToken
const sessionMarkerCookieOptions = {
  ...baseCookieOptions,
  httpOnly: false,
  maxAge: 30 * 24 * 60 * 60 * 1000,
};

export const setAuthCookies = (res, { accessToken, refreshToken } = {}) => {
  if (refreshToken) {
    res.cookie('refreshToken', refreshToken, refreshCookieOptions);
  }
  if (accessToken) {
    res.cookie('accessToken', accessToken, accessCookieOptions);
  }
  res.cookie('auth', '1', sessionMarkerCookieOptions);
};

export const clearAuthCookies = (res) => {
  res.cookie('refreshToken', '', { ...baseCookieOptions, expires: new Date(0) });
  res.cookie('accessToken', '', { ...baseCookieOptions, expires: new Date(0) });
  res.cookie('auth', '', { ...baseCookieOptions, httpOnly: false, expires: new Date(0) });
};

// Поиск актуального пользователя по токену (если профили были объединены,
// старый chatId заменяется на актуальный по email).
export const resolveSessionUser = async (decoded) => {
  if (!decoded) return { user: null, migrated: false };
  if (decoded.chatId != null) {
    const byChat = await Users.findOne({
      where: { chatId: decoded.chatId },
      attributes: ['id', 'chatId', 'email'],
    });
    if (byChat) return { user: byChat, migrated: false };
  }
  const normalizedEmail = String(decoded.email || '').trim().toLowerCase();
  if (normalizedEmail) {
    const byEmail = await Users.findOne({
      where: { email: normalizedEmail },
      attributes: ['id', 'chatId', 'email'],
    });
    if (byEmail) return { user: byEmail, migrated: true };
  }
  return { user: null, migrated: false };
};

router.post('/auth/login', authLimiter, async (req, res) => {
  try {

    const {data} = req.body;

    const validator = new AuthDataValidator({
      botToken: process.env.BOT_AUTH_TOKEN,
    });

    const userData = objectToAuthDataMap(data);

    const result = await validator.validate(userData);
    // 'Error: Unauthorized! The data has expired.'

    if (!result) {
      return res.status(401).json({error: 'Invalid hash'});
    }

    // Сохраняем @username и аватар из Telegram (не перезаписывая свой кастомный аватар)
    try {
      const existingUser = await Users.findOne({where: {chatId: result.id}});
      if (existingUser) {
        const patch = {};
        if (result.username && result.username !== existingUser.telegramUsername) {
          patch.telegramUsername = result.username;
        }
        if (result.photo_url && existingUser.avatarSource !== 'custom') {
          patch.avatar = result.photo_url;
          patch.avatarSource = 'telegram';
        }
        if (Object.keys(patch).length > 0) {
          await existingUser.update(patch);
        }
      }
    } catch (syncErr) {
      console.error('[auth] Не удалось синхронизировать TG username/avatar:', syncErr?.message);
    }

    const jwt = {
      chatId: result.id,
      photo: result.photo_url,
    }

    // Создание токенов
    const accessToken = await generateAccessToken(jwt);
    const refreshToken = await generateRefreshToken(jwt);

    // Отправка токенов
    setAuthCookies(res, { accessToken, refreshToken });

    await logEvent(EVENT_TYPES.USER_LOGIN, {
      chatId: result.id,
      payload: { method: 'telegram', username: result.username || null },
    });

    return res.status(200).json({accessToken, chatId: result.id});
  } catch (err) {
    console.error('Error during login:', err);
    return res.status(500).json({error: 'Internal server error'});
  }
});

// Невидимый challenge-токен для защиты формы регистрации от ботов
router.get('/auth/register-challenge', registerChallengeLimiter, (req, res) => {
  try {
    const challenge = issueRegisterChallenge();
    res.set('Cache-Control', 'no-store');
    return res.status(200).json(challenge);
  } catch (err) {
    console.error('Error issuing register challenge:', err);
    return res.status(500).json({ error: 'Не удалось инициализировать проверку безопасности' });
  }
});

// Регистрация по Email + Пароль
router.post('/auth/register-credentials', registerLimiter, async (req, res) => {
  try {
    const {
      name,
      email,
      password,
      website,
      challengeToken,
      challengeSolution,
    } = req.body || {};

    // 1. Невидимая антибот-проверка (honeypot + HMAC + timing + SHA-256 PoW)
    const guardCheck = verifyRegisterChallenge({
      token: challengeToken,
      solution: challengeSolution,
      honeypot: website,
    });
    if (!guardCheck.ok) {
      return res.status(400).json({ error: guardCheck.message, code: guardCheck.code });
    }

    const trimmedName = name?.trim();
    const normalizedEmail = email?.trim()?.toLowerCase();

    if (!trimmedName || trimmedName.length < 2) {
      return res.status(400).json({ error: 'Имя должно содержать не менее 2 символов' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!normalizedEmail || !emailRegex.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Некорректный адрес электронной почты' });
    }

    // 2. Запрет одноразовых (временных) почтовых сервисов
    if (isDisposableEmail(normalizedEmail)) {
      return res.status(400).json({
        error: 'Регистрация на временную (одноразовую) почту запрещена. Используйте постоянный email.',
      });
    }

    // 3. Проверка существования почтового домена (MX / A DNS)
    const mxCheck = await verifyEmailDomainMx(normalizedEmail);
    if (!mxCheck.ok) {
      return res.status(400).json({
        error: 'Почтовый домен не найден или не принимает письма. Проверьте адрес электронной почты.',
      });
    }

    if (!password || password.length < 8) {
      return res.status(400).json({ error: 'Пароль должен быть не менее 8 символов' });
    }

    const existingUser = await Users.findOne({ where: { email: normalizedEmail } });
    if (existingUser) {
      return res.status(409).json({ error: 'Пользователь с таким email уже зарегистрирован' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    // Уникальный отрицательный chatId для связей по внешним ключам (cars, events) без коллизий с реальными TG ID
    const syntheticChatId = -(Date.now() * 1000 + Math.floor(Math.random() * 1000));

    const user = await Users.create({
      chatId: syntheticChatId,
      name: trimmedName,
      email: normalizedEmail,
      password: passwordHash,
      color: randomColor(),
    });

    const userRole = await Roles.findOne({ where: { value: ROLES.USER } });
    if (userRole) {
      await UserRoles.findOrCreate({
        where: { userId: user.id, roleId: userRole.id },
        defaults: { userId: user.id, roleId: userRole.id },
      });
    }

    await logEvent(EVENT_TYPES.USER_REGISTERED, {
      chatId: user.chatId,
      payload: { name: user.name, email: user.email, method: 'email' },
    });

    const jwt = {
      chatId: user.chatId,
      email: user.email,
    };

    const accessToken = await generateAccessToken(jwt);
    const refreshToken = await generateRefreshToken(jwt);

    setAuthCookies(res, { accessToken, refreshToken });

    return res.status(200).json({
      user: {
        id: user.id,
        chatId: user.chatId,
        name: user.name,
        email: user.email,
        color: user.color,
      },
      accessToken,
    });
  } catch (err) {
    console.error('Error registering with credentials:', err);
    return res.status(500).json({ error: 'Ошибка при регистрации' });
  }
});

// Авторизация по Email + Пароль
router.post('/auth/login-credentials', authLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const normalizedEmail = email?.trim()?.toLowerCase();

    if (!normalizedEmail || !password) {
      return res.status(400).json({ error: 'Укажите email и пароль' });
    }

    const user = await Users.findOne({ where: { email: normalizedEmail } });
    if (!user || !user.password) {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }

    if (user.banned) {
      return res.status(403).json({ error: 'Пользователь заблокирован', reason: user.banReason });
    }

    const jwt = {
      chatId: user.chatId,
      email: user.email,
    };

    const accessToken = await generateAccessToken(jwt);
    const refreshToken = await generateRefreshToken(jwt);

    setAuthCookies(res, { accessToken, refreshToken });

    await logEvent(EVENT_TYPES.USER_LOGIN, {
      chatId: user.chatId,
      payload: { method: 'email', name: user.name || null, email: user.email || null },
    });

    return res.status(200).json({
      user: {
        id: user.id,
        chatId: user.chatId,
        name: user.name,
        email: user.email,
        color: user.color,
      },
      accessToken,
    });
  } catch (err) {
    console.error('Error during login with credentials:', err);
    return res.status(500).json({ error: 'Ошибка при входе' });
  }
});

// Привязка/смена Email и пароля для авторизованного пользователя
router.post('/auth/set-credentials', authenticateAccessToken, async (req, res) => {
  try {
    const chatId = req.user?.chatId;
    if (!chatId) {
      return res.status(401).json({ error: 'Требуется авторизация' });
    }

    const { email, password, currentPassword } = req.body || {};
    const normalizedEmail = email?.trim()?.toLowerCase();

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!normalizedEmail || !emailRegex.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Некорректный адрес электронной почты' });
    }

    if (!password || password.length < 8) {
      return res.status(400).json({ error: 'Пароль должен быть не менее 8 символов' });
    }

    const user = await Users.findOne({ where: { chatId } });
    if (!user) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }

    // Если у пользователя уже был задан пароль — требуем подтверждения текущего пароля
    if (user.password) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Введите текущий пароль для подтверждения' });
      }
      const isMatch = await bcrypt.compare(currentPassword, user.password);
      if (!isMatch) {
        return res.status(400).json({ error: 'Неверный текущий пароль' });
      }
    }

    const otherUser = await Users.findOne({ where: { email: normalizedEmail } });
    if (otherUser && otherUser.id !== user.id) {
      return res.status(409).json({ error: 'Этот email уже привязан к другому аккаунту' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await user.update({
      email: normalizedEmail,
      password: passwordHash,
    });

    return res.status(200).json({
      message: 'Email и пароль успешно сохранены',
      email: user.email,
    });
  } catch (err) {
    console.error('Error setting credentials:', err);
    return res.status(500).json({ error: 'Ошибка сохранения данных' });
  }
});

router.post('/auth/refresh-token', authLimiter, async (req, res) => {
  try {

    const {refreshToken} = req.cookies;

    if (!refreshToken) {
      return res.status(401).json({error: 'Refresh token not provided'});
    }

    // Проверка Refresh Token
    const decoded = await verifyToken(refreshToken);
    const { user } = await resolveSessionUser(decoded);
    if (!user) {
      clearAuthCookies(res);
      return res.status(401).json({error: 'User not found'});
    }

    // Ротация: только полезная нагрузка с актуальным chatId/email, без служебных полей (iat/exp)
    const payload = {
      chatId: Number(user.chatId),
      photo: decoded.photo,
      email: user.email || decoded.email,
    };

    // Создание новых токенов (ротация refresh)
    const accessToken = await generateAccessToken(payload);
    const newRefreshToken = await generateRefreshToken(payload);

    // Обновление Refresh Token в куки
    setAuthCookies(res, { accessToken, refreshToken: newRefreshToken });

    return res.status(200).json({accessToken, refreshToken: newRefreshToken});
  } catch (err) {
    console.error('Error refreshing tokens:', err);
    return res.status(401).json({error: 'Invalid refresh token'});
  }
});

router.post('/auth/access-token', authLimiter, async (req, res) => {
  try {

    const {refreshToken} = req.cookies;

    if (!refreshToken) {
      return res.status(401).json({error: 'Refresh token not provided'});
    }

    // Проверка Refresh Token
    const decoded = await verifyToken(refreshToken);
    const { user, migrated } = await resolveSessionUser(decoded);
    if (!user) {
      clearAuthCookies(res);
      return res.status(401).json({error: 'User not found'});
    }

    // Создание нового access-токена (при слиянии профилей обновляем и refreshToken)
    const payload = {
      chatId: Number(user.chatId),
      photo: decoded.photo,
      email: user.email || decoded.email,
    };
    const accessToken = await generateAccessToken(payload);
    const newRefreshToken = migrated ? await generateRefreshToken(payload) : undefined;

    setAuthCookies(res, { accessToken, refreshToken: newRefreshToken });

    return res.status(200).json({accessToken});
  } catch (err) {
    console.error('Error refreshing tokens:', err);
    return res.status(401).json({error: 'Invalid refresh token'});
  }
});

router.post('/auth/logout', async (req, res) => {
  try {

    // Очистка кук (атрибуты должны совпадать с установленными)
    clearAuthCookies(res);

    return res.status(200).json({message: 'Logged out'});
  } catch (err) {
    console.error('Error logout:', err);
    return res.status(401).json({error: 'Logout not complete'});
  }
});

// Запрос на сброс пароля (по Email)
router.post('/auth/forgot-password', authLimiter, async (req, res) => {
  try {
    const { email } = req.body || {};
    const normalizedEmail = email?.trim()?.toLowerCase();

    if (!normalizedEmail) {
      return res.status(400).json({ error: 'Укажите адрес электронной почты' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Некорректный адрес электронной почты' });
    }

    const genericResponse = {
      message: 'Если указанный email зарегистрирован, ссылка для сброса пароля будет отправлена в течение нескольких минут.'
    };

    const user = await Users.findOne({ where: { email: normalizedEmail } });
    if (!user) {
      // Защита от перебора email: одинаковый ответ
      return res.status(200).json(genericResponse);
    }

    if (user.banned) {
      // Не раскрываем статус блокировки/существования аккаунта без авторизации
      return res.status(200).json(genericResponse);
    }

    const now = new Date();
    const usedCleanupCutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);

    // Очищаем истёкшие и старые использованные токены
    await PasswordResetTokens.destroy({
      where: {
        [Op.or]: [
          { expiresAt: { [Op.lt]: now } },
          { used: true, updatedAt: { [Op.lt]: usedCleanupCutoff } },
        ],
      },
    }).catch(() => {});

    // Аннулируем все предыдущие активные токены сброса пользователя
    await PasswordResetTokens.update(
      { used: true },
      { where: { userId: user.id, used: false } }
    );

    // Генерируем новый токен и сохраняем в БД только его SHA-256 хеш
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 час

    await PasswordResetTokens.create({
      userId: user.id,
      token: tokenHash,
      expiresAt,
      used: false,
    });

    const frontUrl = process.env.URL_FRONT || 'https://vagclub21.ru';
    const resetUrl = `${frontUrl}/reset-password?token=${token}`;

    let deliveredVia = [];

    // 1. Отправка через Telegram бота авторизации VW21AuthBot (если привязан реальный аккаунт TG)
    const hasTelegram = user.chatId && Number(user.chatId) > 0;
    if (hasTelegram) {
      try {
        const { authBot, bot } = await import("../index.js");
        const targetBot = authBot || bot;
        const message = `🔑 <b>Сброс пароля на VAGClub21</b>\n\nЗдравствуйте, <b>${user.name || 'пользователь'}</b>!\nВы запросили сброс пароля для входа по email: <code>${user.email}</code>.\n\nДля создания нового пароля перейдите по ссылке:\n👉 <a href="${resetUrl}"><b>Сбросить пароль</b></a>\n\n⏳ <i>Ссылка действительна 1 час. Если это были не вы, просто проигнорируйте данное сообщение.</i>`;
        await targetBot.sendMessage(user.chatId, message, {
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        });
        deliveredVia.push('telegram-authbot');
      } catch (tgErr) {
        console.error('[auth] Ошибка отправки ссылки через VW21AuthBot:', tgErr?.message);
        // Резервная попытка через основного бота
        try {
          const { bot } = await import("../index.js");
          if (bot) {
            await bot.sendMessage(user.chatId, message, {
              parse_mode: 'HTML',
              disable_web_page_preview: true,
            });
            deliveredVia.push('telegram-mainbot');
          }
        } catch (fallbackErr) {
          console.error('[auth] Ошибка отправки ссылки в Telegram:', fallbackErr?.message);
        }
      }
    }

    // 2. Отправка через Email (если SMTP настроен)
    if (isEmailConfigured()) {
      try {
        await sendPasswordResetEmail({
          to: user.email,
          resetUrl,
          userName: user.name,
        });
        deliveredVia.push('email');
      } catch (mailErr) {
        console.error('[auth] Ошибка отправки email для сброса пароля:', mailErr?.message);
      }
    } else {
      console.warn(`[auth] SMTP не настроен. Ссылка сброса пароля не отправлена по email (userId=${user.id}).`);
    }

    await logEvent(EVENT_TYPES.USER_UPDATED, {
      chatId: user.chatId,
      payload: {
        action: 'forgot_password_requested',
        name: user.name,
        email: user.email,
        deliveredVia,
      },
    });

    return res.status(200).json(genericResponse);
  } catch (err) {
    console.error('Error during forgot-password:', err);
    return res.status(500).json({ error: 'Ошибка при отправке ссылки для сброса пароля' });
  }
});

// Установка нового пароля по токену
router.post('/auth/reset-password', authLimiter, async (req, res) => {
  try {
    const { token, password } = req.body || {};

    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Токен сброса пароля не передан' });
    }

    if (!password || password.length < 8) {
      return res.status(400).json({ error: 'Пароль должен быть не менее 8 символов' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const resetToken = await PasswordResetTokens.findOne({
      where: {
        token: { [Op.or]: [tokenHash, token] },
        used: false,
        expiresAt: { [Op.gt]: new Date() },
      },
      include: [
        {
          model: Users,
          as: 'user',
        },
      ],
    });

    if (!resetToken || !resetToken.user) {
      return res.status(400).json({
        error: 'Ссылка для сброса пароля недействительна или срок её действия истёк'
      });
    }

    const user = resetToken.user;
    if (user.banned) {
      return res.status(403).json({ error: 'Пользователь заблокирован', reason: user.banReason });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    await user.update({ password: passwordHash });
    await resetToken.update({ used: true });

    await logEvent(EVENT_TYPES.USER_UPDATED, {
      chatId: user.chatId,
      payload: {
        action: 'password_reset_completed',
        name: user.name,
        email: user.email,
      },
    });

    return res.status(200).json({
      message: 'Пароль успешно обновлён! Теперь вы можете войти с новым паролем.'
    });
  } catch (err) {
    console.error('Error during reset-password:', err);
    return res.status(500).json({ error: 'Ошибка при установке нового пароля' });
  }
});

export default router;
