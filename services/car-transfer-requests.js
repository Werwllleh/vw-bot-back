import {Op} from 'sequelize';
import sequelize from '../db.js';
import {Cars, CarTransferRequests, Users} from '../models.js';
import {getUserCar} from './cars.js';
import {buildCarSlug, EVENT_TYPES, logEvent} from './events.js';

const DAILY_REQUEST_LIMIT = 3;
const MIN_COMMENT_LEN = 15;
const MAX_COMMENT_LEN = 1000;

const escapeHtml = (str) =>
  String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const sendTelegramSafe = async (chatId, text) => {
  const numId = Number(chatId);
  if (!Number.isFinite(numId) || numId <= 0) return false;
  try {
    const {authBot, bot} = await import('../index.js');
    const primary = authBot || bot;
    if (primary) {
      try {
        await primary.sendMessage(numId, text, {
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        });
        return true;
      } catch (err) {
        if (bot && bot !== primary) {
          await bot.sendMessage(numId, text, {
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          });
          return true;
        }
        throw err;
      }
    }
  } catch (err) {
    console.error(`[car-transfer] Не удалось отправить Telegram-уведомление (${numId}):`, err?.message);
  }
  return false;
};

const serializeUserBrief = (user) => {
  if (!user) return null;
  const chatIdNum = Number(user.chatId);
  return {
    id: user.id,
    chatId: String(user.chatId),
    name: user.name || null,
    email: user.email || null,
    telegramUsername: user.telegramUsername || null,
    avatar: user.avatar || null,
    color: user.color || null,
    banned: Boolean(user.banned),
    isTelegram: Number.isFinite(chatIdNum) && chatIdNum > 0,
    createdAt: user.createdAt || null,
  };
};

const serializeTransferRequest = (row) => {
  const car = row.car || null;
  return {
    id: row.id,
    carId: row.carId,
    carNumber: row.carNumber,
    carTitle: row.carTitle,
    car: car
      ? {
          id: car.id,
          brand: car.brand,
          model: car.model,
          year: car.year,
          number: car.number,
          slug: buildCarSlug(car),
          chatId: String(car.chatId),
        }
      : null,
    requesterChatId: String(row.requesterChatId),
    currentOwnerChatId: String(row.currentOwnerChatId),
    requester: serializeUserBrief(row.requester),
    currentOwner: serializeUserBrief(row.currentOwner),
    status: row.status,
    comment: row.comment,
    rejectReason: row.rejectReason || null,
    ownerNotified: Boolean(row.ownerNotified),
    reviewedBy: row.reviewedBy ? String(row.reviewedBy) : null,
    reviewedAt: row.reviewedAt || null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

export const getPendingCarTransferRequestsCount = async () => {
  return CarTransferRequests.count({where: {status: 'pending'}});
};

export const createCarTransferRequest = async ({requesterChatId, carNumber, comment}) => {
  const cleanComment = String(comment || '').trim();
  if (cleanComment.length < MIN_COMMENT_LEN) {
    throw new Error('COMMENT_TOO_SHORT');
  }
  if (cleanComment.length > MAX_COMMENT_LEN) {
    throw new Error('COMMENT_TOO_LONG');
  }

  const requester = await Users.findOne({where: {chatId: requesterChatId}});
  if (!requester) throw new Error('USER_NOT_FOUND');
  if (requester.banned) throw new Error('USER_BANNED');

  const car = await getUserCar(carNumber);
  if (!car) throw new Error('CAR_NOT_FOUND');

  if (String(car.chatId) === String(requester.chatId)) {
    throw new Error('ALREADY_OWNER');
  }

  const existingPending = await CarTransferRequests.findOne({
    where: {
      carId: car.id,
      requesterChatId: requester.chatId,
      status: 'pending',
    },
  });
  if (existingPending) {
    throw new Error('REQUEST_ALREADY_PENDING');
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recentCount = await CarTransferRequests.count({
    where: {
      requesterChatId: requester.chatId,
      createdAt: {[Op.gte]: since},
    },
  });
  if (recentCount >= DAILY_REQUEST_LIMIT) {
    throw new Error('DAILY_LIMIT_EXCEEDED');
  }

  const carTitle = [car.brand, car.model, car.year ? `(${car.year})` : '']
    .filter(Boolean)
    .join(' ');

  const row = await CarTransferRequests.create({
    carId: car.id,
    requesterChatId: requester.chatId,
    currentOwnerChatId: car.chatId,
    carNumber: car.number,
    carTitle,
    status: 'pending',
    comment: cleanComment,
    ownerNotified: false,
  });

  // 1. Уведомляем текущего владельца в Telegram (если у него реальный TG chatId)
  const currentOwnerChatNum = Number(car.chatId);
  if (Number.isFinite(currentOwnerChatNum) && currentOwnerChatNum > 0) {
    const ownerMsg = [
      '🚗 <b>Заявка на перенос автомобиля в VAGClub21</b>',
      '',
      `На ваш автомобиль <b>${escapeHtml(carTitle)}</b> (госномер <code>${escapeHtml(car.number)}</code>) подана заявка на перенос в другой профиль.`,
      '',
      '• Если это вы зашли с нового аккаунта (например, по email) — просто войдите через Telegram, чтобы сохранить свой профиль, либо дождитесь одобрения администратором.',
      '• Если вы <b>не подавали</b> эту заявку — сообщите администратору клуба, мы сразу её отклоним.',
    ].join('\n');

    const delivered = await sendTelegramSafe(currentOwnerChatNum, ownerMsg);
    if (delivered) {
      await row.update({ownerNotified: true});
    }
  }

  // 2. Уведомляем администратора в Telegram (если задан process.env.ADMIN)
  const adminChatId = process.env.ADMIN;
  if (adminChatId) {
    const frontUrl = process.env.URL_FRONT || 'https://vagclub21.ru';
    const currentOwner = await Users.findOne({
      where: {chatId: car.chatId},
      attributes: ['name', 'telegramUsername', 'email'],
    }).catch(() => null);

    const adminMsg = [
      '🔔 <b>Новая заявка на перенос авто</b>',
      '',
      `<b>Авто:</b> ${escapeHtml(carTitle)} · <code>${escapeHtml(car.number)}</code>`,
      `<b>Заявитель:</b> ${escapeHtml(requester.name || `#${requester.chatId}`)}${requester.email ? ` (${escapeHtml(requester.email)})` : ''}`,
      `<b>Текущий владелец:</b> ${escapeHtml(currentOwner?.name || `#${car.chatId}`)}${currentOwner?.telegramUsername ? ` (@${escapeHtml(currentOwner.telegramUsername)})` : ''}`,
      `<b>Комментарий:</b> ${escapeHtml(cleanComment)}`,
      '',
      `👉 <a href="${frontUrl}/admin/cars?tab=requests">Открыть заявки в админке</a>`,
    ].join('\n');

    sendTelegramSafe(adminChatId, adminMsg).catch(() => {});
  }

  await logEvent(EVENT_TYPES.CAR_TRANSFER_REQUESTED, {
    chatId: requester.chatId,
    payload: {
      requestId: row.id,
      carId: car.id,
      carNumber: car.number,
      carTitle,
      currentOwnerChatId: String(car.chatId),
    },
  });

  const hydrated = await CarTransferRequests.findByPk(row.id, {
    include: [
      {model: Cars, as: 'car'},
      {model: Users, as: 'requester'},
      {model: Users, as: 'currentOwner'},
    ],
  });

  return serializeTransferRequest(hydrated || row);
};

export const listCarTransferRequests = async ({status = 'pending'} = {}) => {
  const where = {};
  if (status && status !== 'all') {
    where.status = status;
  }

  const rows = await CarTransferRequests.findAll({
    where,
    include: [
      {model: Cars, as: 'car'},
      {model: Users, as: 'requester'},
      {model: Users, as: 'currentOwner'},
    ],
    order: [['createdAt', 'DESC']],
    limit: 200,
  });

  return rows.map(serializeTransferRequest);
};

export const approveCarTransferRequest = async ({requestId, adminChatId = null}) => {
  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_REQUEST_ID');

  const result = await sequelize.transaction(async (t) => {
    const row = await CarTransferRequests.findByPk(id, {
      include: [
        {model: Cars, as: 'car'},
        {model: Users, as: 'requester'},
        {model: Users, as: 'currentOwner'},
      ],
      transaction: t,
      lock: t.LOCK.UPDATE,
    });

    if (!row) throw new Error('REQUEST_NOT_FOUND');
    if (row.status !== 'pending') throw new Error('REQUEST_ALREADY_RESOLVED');

    const car = await Cars.findByPk(row.carId, {transaction: t, lock: t.LOCK.UPDATE});
    if (!car) throw new Error('CAR_NOT_FOUND');

    const requester = await Users.findOne({
      where: {chatId: row.requesterChatId},
      transaction: t,
    });
    if (!requester) throw new Error('REQUESTER_NOT_FOUND');

    const prevChatId = String(car.chatId);
    const nextChatId = String(requester.chatId);

    car.chatId = requester.chatId;
    await car.save({transaction: t});

    const now = new Date();
    await row.update(
      {
        status: 'approved',
        reviewedBy: adminChatId,
        reviewedAt: now,
      },
      {transaction: t},
    );

    // Автоматически отклоняем другие pending-заявки на этот же автомобиль
    await CarTransferRequests.update(
      {
        status: 'rejected',
        rejectReason: 'Автомобиль передан по другой заявке',
        reviewedBy: adminChatId,
        reviewedAt: now,
      },
      {
        where: {
          carId: car.id,
          status: 'pending',
          id: {[Op.ne]: row.id},
        },
        transaction: t,
      },
    );

    return {row, car, requester, prevChatId, nextChatId};
  });

  const {row, car, requester, prevChatId, nextChatId} = result;

  await logEvent(EVENT_TYPES.ADMIN_CAR_TRANSFER_APPROVED, {
    chatId: adminChatId,
    payload: {
      requestId: row.id,
      carId: car.id,
      slug: buildCarSlug(car),
      carNumber: car.number,
      carTitle: row.carTitle,
      prevChatId,
      newChatId: nextChatId,
      newOwnerName: requester.name || null,
    },
  });

  await logEvent(EVENT_TYPES.ADMIN_CAR_OWNER_CHANGED, {
    chatId: adminChatId,
    payload: {
      carId: car.id,
      slug: buildCarSlug(car),
      brand: car.brand,
      model: car.model,
      year: car.year || null,
      number: car.number || null,
      prevChatId,
      prevOwnerName: row.currentOwner?.name || null,
      newChatId: nextChatId,
      newOwnerName: requester.name || null,
    },
  });

  // Уведомляем заявителя, если у него есть Telegram
  if (Number(requester.chatId) > 0) {
    sendTelegramSafe(
      requester.chatId,
      `✅ <b>Заявка на перенос одобрена!</b>\n\nАвтомобиль <b>${escapeHtml(row.carTitle || car.number)}</b> (<code>${escapeHtml(car.number)}</code>) перенесён в ваш гараж на VAGClub21.`,
    ).catch(() => {});
  }

  return serializeTransferRequest(row);
};

export const rejectCarTransferRequest = async ({requestId, adminChatId = null, rejectReason = null}) => {
  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_REQUEST_ID');

  const row = await CarTransferRequests.findByPk(id, {
    include: [
      {model: Cars, as: 'car'},
      {model: Users, as: 'requester'},
      {model: Users, as: 'currentOwner'},
    ],
  });

  if (!row) throw new Error('REQUEST_NOT_FOUND');
  if (row.status !== 'pending') throw new Error('REQUEST_ALREADY_RESOLVED');

  const cleanReason = String(rejectReason || '').trim().slice(0, 500) || null;
  await row.update({
    status: 'rejected',
    rejectReason: cleanReason,
    reviewedBy: adminChatId,
    reviewedAt: new Date(),
  });

  await logEvent(EVENT_TYPES.ADMIN_CAR_TRANSFER_REJECTED, {
    chatId: adminChatId,
    payload: {
      requestId: row.id,
      carId: row.carId,
      carNumber: row.carNumber,
      carTitle: row.carTitle,
      requesterChatId: String(row.requesterChatId),
      rejectReason: cleanReason,
    },
  });

  if (Number(row.requesterChatId) > 0) {
    const reasonText = cleanReason ? `\n\n<b>Причина:</b> ${escapeHtml(cleanReason)}` : '';
    sendTelegramSafe(
      row.requesterChatId,
      `❌ <b>Заявка на перенос отклонена</b>\n\nЗаявка на автомобиль <b>${escapeHtml(row.carTitle || row.carNumber)}</b> (<code>${escapeHtml(row.carNumber)}</code>) не одобрена администратором.${reasonText}`,
    ).catch(() => {});
  }

  return serializeTransferRequest(row);
};
