import * as webpush from 'web-push';
import {Op} from 'sequelize';
import {PushSubscriptions, Users} from '../models.js';
import {authBot, bot} from '../index.js';
import {isEmailConfigured, sendMeetNotificationEmail} from './email.js';

let vapidConfigured = false;

export const getVapidPublicKey = () => String(process.env.VAPID_PUBLIC_KEY || '').trim();

export const isVapidConfigured = () => {
  const pub = getVapidPublicKey();
  const priv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  return Boolean(pub && priv);
};

const ensureWebPush = () => {
  if (vapidConfigured) return true;
  const pub = getVapidPublicKey();
  const priv = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(process.env.VAPID_SUBJECT || 'mailto:info@vagclub21.ru').trim();
  if (!pub || !priv) return false;
  webpush.setVapidDetails(subject, pub, priv);
  vapidConfigured = true;
  return true;
};

export const savePushSubscription = async ({endpoint, keys, chatId = null, userAgent = null}) => {
  const cleanEndpoint = String(endpoint || '').trim();
  const p256dh = String(keys?.p256dh || '').trim();
  const auth = String(keys?.auth || '').trim();
  if (!cleanEndpoint || !p256dh || !auth) {
    throw new Error('INVALID_SUBSCRIPTION');
  }

  const ua = userAgent ? String(userAgent).slice(0, 300) : null;
  const parsedChatId = chatId !== null && chatId !== undefined && String(chatId).trim() !== ''
    ? String(chatId).trim()
    : null;

  const existing = await PushSubscriptions.findOne({where: {endpoint: cleanEndpoint}});
  if (existing) {
    await existing.update({
      p256dh,
      auth,
      ...(parsedChatId ? {chatId: parsedChatId} : {}),
      ...(ua ? {userAgent: ua} : {}),
    });
    return existing;
  }

  return PushSubscriptions.create({
    endpoint: cleanEndpoint,
    p256dh,
    auth,
    chatId: parsedChatId,
    userAgent: ua,
  });
};

export const removePushSubscription = async (endpoint) => {
  const cleanEndpoint = String(endpoint || '').trim();
  if (!cleanEndpoint) return 0;
  return PushSubscriptions.destroy({where: {endpoint: cleanEndpoint}});
};

export const getMeetNotificationStats = async () => {
  const [pushCount, pushUsersCount, telegramCount, telegramTotal, emailCount, emailTotal] = await Promise.all([
    PushSubscriptions.count(),
    PushSubscriptions.count({where: {chatId: {[Op.not]: null}}}),
    Users.count({
      where: {
        chatId: {[Op.gt]: 0},
        banned: false,
        notifyMeetTelegram: true,
      },
    }),
    Users.count({
      where: {
        chatId: {[Op.gt]: 0},
        banned: false,
      },
    }),
    Users.count({
      where: {
        email: {[Op.and]: [{[Op.not]: null}, {[Op.ne]: ''}]},
        banned: false,
        notifyMeetEmail: true,
      },
    }),
    Users.count({
      where: {
        email: {[Op.and]: [{[Op.not]: null}, {[Op.ne]: ''}]},
        banned: false,
      },
    }),
  ]);
  const pushGuestsCount = Math.max(0, pushCount - pushUsersCount);
  return {
    pushCount,
    pushUsersCount,
    pushGuestsCount,
    telegramCount,
    telegramTotal,
    emailCount,
    emailTotal,
    vapidConfigured: isVapidConfigured(),
    emailConfigured: isEmailConfigured(),
  };
};

const sendWebPushBatch = async (subscriptions, payloadObj) => {
  if (!ensureWebPush()) {
    return {sent: 0, removed: 0, failed: subscriptions.length, error: 'VAPID не настроен'};
  }

  const payload = JSON.stringify(payloadObj);
  let sent = 0;
  let removed = 0;
  let failed = 0;
  const deadIds = [];

  const CHUNK = 20;
  for (let i = 0; i < subscriptions.length; i += CHUNK) {
    const slice = subscriptions.slice(i, i + CHUNK);
    await Promise.all(
      slice.map(async (sub) => {
        try {
          await webpush.sendNotification(
            {
              endpoint: sub.endpoint,
              keys: {
                p256dh: sub.p256dh,
                auth: sub.auth,
              },
            },
            payload,
            {TTL: 60 * 60 * 12},
          );
          sent += 1;
        } catch (err) {
          const code = Number(err?.statusCode || 0);
          if (code === 404 || code === 410) {
            deadIds.push(sub.id);
            removed += 1;
          } else {
            failed += 1;
          }
        }
      }),
    );
  }

  if (deadIds.length > 0) {
    await PushSubscriptions.destroy({where: {id: {[Op.in]: deadIds}}}).catch(() => {});
  }

  return {sent, removed, failed};
};

const escapeHtml = (str) =>
  String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sendTelegramBatch = async (chatIds, {title, body, url}) => {
  const targetBot = authBot || bot;
  if (!targetBot) {
    return {sent: 0, blocked: 0, failed: chatIds.length, error: 'Telegram-бот не инициализирован'};
  }

  const fullUrl = /^https?:\/\//i.test(url)
    ? url
    : `https://vagclub21.ru${url.startsWith('/') ? url : `/${url}`}`;

  const text = `<b>${escapeHtml(title)}</b>\n\n${escapeHtml(body)}`;
  const options = {
    parse_mode: 'HTML',
    disable_web_page_preview: false,
    reply_markup: {
      inline_keyboard: [[{text: 'Подробнее о встрече', url: fullUrl}]],
    },
  };

  let sent = 0;
  let blocked = 0;
  let failed = 0;
  let lastError = null;

  for (const chatId of chatIds) {
    try {
      await targetBot.sendMessage(chatId, text, options);
      sent += 1;
    } catch (err) {
      const code = Number(err?.response?.body?.error_code || err?.response?.statusCode || 0);
      const desc = err?.response?.body?.description || err?.message || 'unknown error';
      lastError = desc;
      if (code === 403 || code === 400) {
        blocked += 1;
      } else {
        failed += 1;
      }
    }
    if (chatIds.length > 1) {
      await sleep(45);
    }
  }

  return {sent, blocked, failed, ...(lastError && sent === 0 ? {lastError} : {})};
};

const sendEmailBatch = async (recipients, {title, body, url}) => {
  if (!isEmailConfigured()) {
    return {sent: 0, failed: recipients.length, error: 'SMTP не настроен на сервере'};
  }

  let sent = 0;
  let failed = 0;
  let lastError = null;

  for (const recipient of recipients) {
    try {
      await sendMeetNotificationEmail({
        to: recipient.email,
        userName: recipient.name || 'Участник клуба',
        title,
        body,
        url,
      });
      sent += 1;
    } catch (err) {
      failed += 1;
      lastError = err?.message || 'unknown error';
    }
    if (recipients.length > 1) {
      await sleep(150);
    }
  }

  return {sent, failed, ...(lastError && sent === 0 ? {lastError} : {})};
};

export const broadcastMeetNotification = async ({
  title,
  body,
  url = '/meet',
  channels = {webPush: true, telegram: true, email: false},
  testOnly = false,
  adminChatId = null,
  adminEndpoint = null,
}) => {
  const cleanTitle = String(title || '').trim().slice(0, 120);
  const cleanBody = String(body || '').trim().slice(0, 500);
  const cleanUrl = String(url || '/meet').trim() || '/meet';

  if (!cleanTitle || !cleanBody) {
    throw new Error('INVALID_NOTIFICATION_CONTENT');
  }

  const result = {
    testOnly: Boolean(testOnly),
    webPush: null,
    telegram: null,
    email: null,
  };

  if (channels?.webPush) {
    let subs = [];
    if (testOnly) {
      if (adminEndpoint) {
        subs = await PushSubscriptions.findAll({where: {endpoint: String(adminEndpoint).trim()}});
      }
      if (subs.length === 0 && adminChatId) {
        subs = await PushSubscriptions.findAll({where: {chatId: String(adminChatId)}});
      }
    } else {
      subs = await PushSubscriptions.findAll();
    }

    result.webPush = await sendWebPushBatch(subs, {
      title: cleanTitle,
      body: cleanBody,
      url: cleanUrl,
      tag: 'vagclub21-meet',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
    });
  }

  if (channels?.telegram) {
    let chatIds = [];
    if (testOnly) {
      if (adminChatId && Number(adminChatId) > 0) {
        chatIds = [String(adminChatId)];
      }
    } else {
      const users = await Users.findAll({
        where: {
          chatId: {[Op.gt]: 0},
          banned: false,
          notifyMeetTelegram: true,
        },
        attributes: ['chatId'],
      });
      chatIds = users.map((u) => String(u.chatId));
    }

    result.telegram = await sendTelegramBatch(chatIds, {
      title: cleanTitle,
      body: cleanBody,
      url: cleanUrl,
    });
  }

  if (channels?.email) {
    let recipients = [];
    if (testOnly) {
      if (adminChatId) {
        const adminUser = await Users.findOne({
          where: {chatId: String(adminChatId)},
          attributes: ['email', 'name'],
        });
        if (adminUser?.email) {
          recipients = [{email: adminUser.email, name: adminUser.name}];
        } else {
          result.email = {sent: 0, failed: 0, error: 'У вашего аккаунта не привязан email'};
        }
      }
    } else {
      const users = await Users.findAll({
        where: {
          email: {[Op.and]: [{[Op.not]: null}, {[Op.ne]: ''}]},
          banned: false,
          notifyMeetEmail: true,
        },
        attributes: ['email', 'name'],
      });
      recipients = users.map((u) => ({email: u.email, name: u.name}));
    }

    if (!result.email) {
      result.email = await sendEmailBatch(recipients, {
        title: cleanTitle,
        body: cleanBody,
        url: cleanUrl,
      });
    }
  }

  return result;
};
