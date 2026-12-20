import express from 'express';
import {authenticateAccessToken, verifyToken} from '../services/auth.js';
import {Users} from '../models.js';
import {
  getVapidPublicKey,
  removePushSubscription,
  savePushSubscription,
} from '../services/notifications.js';

export const notificationsRouter = express.Router();

const extractOptionalChatId = async (req) => {
  try {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const token = bearer || req.cookies?.accessToken;
    if (!token) return null;
    const decoded = await verifyToken(token);
    return decoded?.chatId ?? null;
  } catch {
    return null;
  }
};

// Публичный VAPID-ключ для подписки браузера на Web Push
notificationsRouter.get('/notifications/vapid-public-key', (req, res) => {
  const publicKey = getVapidPublicKey();
  if (!publicKey) {
    return res.status(503).json({error: 'Web Push не настроен на сервере'});
  }
  return res.status(200).json({publicKey});
});

// Сохранить Web Push подписку (доступно и гостям, и авторизованным пользователям)
notificationsRouter.post('/notifications/push/subscribe', async (req, res) => {
  try {
    const {subscription} = req.body || {};
    const sub = subscription || req.body;
    const chatId = await extractOptionalChatId(req);
    const userAgent = req.headers['user-agent'] || null;

    await savePushSubscription({
      endpoint: sub?.endpoint,
      keys: sub?.keys,
      chatId,
      userAgent,
    });

    return res.status(200).json({ok: true});
  } catch (err) {
    if (err.message === 'INVALID_SUBSCRIPTION') {
      return res.status(400).json({error: 'Некорректные данные подписки'});
    }
    console.error('push subscribe error:', err);
    return res.status(500).json({error: 'Не удалось сохранить подписку'});
  }
});

// Удалить Web Push подписку
notificationsRouter.post('/notifications/push/unsubscribe', async (req, res) => {
  try {
    const {endpoint} = req.body || {};
    await removePushSubscription(endpoint);
    return res.status(200).json({ok: true});
  } catch (err) {
    console.error('push unsubscribe error:', err);
    return res.status(500).json({error: 'Не удалось удалить подписку'});
  }
});

// Настройки уведомлений пользователя (Telegram и Email)
notificationsRouter.patch('/notifications/preferences', authenticateAccessToken, async (req, res) => {
  try {
    const chatId = req.user?.chatId;
    if (!chatId) {
      return res.status(401).json({error: 'Не авторизован'});
    }

    const {notifyMeetTelegram, notifyMeetEmail} = req.body || {};
    const updates = {};

    if (notifyMeetTelegram !== undefined) {
      if (typeof notifyMeetTelegram !== 'boolean') {
        return res.status(400).json({error: 'Поле notifyMeetTelegram должно быть булевым'});
      }
      updates.notifyMeetTelegram = notifyMeetTelegram;
    }

    if (notifyMeetEmail !== undefined) {
      if (typeof notifyMeetEmail !== 'boolean') {
        return res.status(400).json({error: 'Поле notifyMeetEmail должно быть булевым'});
      }
      updates.notifyMeetEmail = notifyMeetEmail;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({error: 'Не передано ни одного поля настроек уведомлений'});
    }

    const user = await Users.findOne({where: {chatId}});
    if (!user) {
      return res.status(404).json({error: 'Пользователь не найден'});
    }

    if (updates.notifyMeetEmail === true && !String(user.email || '').trim()) {
      return res.status(400).json({error: 'Сначала привяжите email в блоке «Безопасность и вход»'});
    }

    await user.update(updates);
    return res.status(200).json({
      notifyMeetTelegram: Boolean(user.notifyMeetTelegram),
      notifyMeetEmail: Boolean(user.notifyMeetEmail),
    });
  } catch (err) {
    console.error('notification preferences error:', err);
    return res.status(500).json({error: 'Не удалось сохранить настройки уведомлений'});
  }
});
