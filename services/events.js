import {Op} from 'sequelize';
import {Cars, Events, Users} from '../models.js';

// Типы событий журнала дашборда.
export const EVENT_TYPES = {
  USER_REGISTERED: 'user_registered',
  USER_LOGIN: 'user_login',
  CAR_ADDED: 'car_added',
  CAR_UPDATED: 'car_updated',
  CAR_DELETED: 'car_deleted',
  CAR_PHOTO_SKIPPED: 'car_photo_skipped',
  CAR_PHOTO_UPLOAD_ERROR: 'car_photo_upload_error',
  PARTNER_CREATED: 'partner_created',
  USER_UPDATED: 'user_updated',
  COMPANY_UPDATED: 'company_updated',
  ADMIN_USER_UPDATED: 'admin_user_updated',
  ADMIN_ROLE_CHANGED: 'admin_role_changed',
  ADMIN_CAR_UPDATED: 'admin_car_updated',
  ADMIN_CAR_DELETED: 'admin_car_deleted',
  ADMIN_CAR_OWNER_CHANGED: 'admin_car_owner_changed',
  CAR_TRANSFER_REQUESTED: 'car_transfer_requested',
  ADMIN_CAR_TRANSFER_APPROVED: 'admin_car_transfer_approved',
  ADMIN_CAR_TRANSFER_REJECTED: 'admin_car_transfer_rejected',
  ADMIN_COMPANY_ATTACHED: 'admin_company_attached',
  ADMIN_COMPANY_DETACHED: 'admin_company_detached',
  COMPANY_ATTACH_REQUESTED: 'company_attach_requested',
  ADMIN_COMPANY_ATTACH_REJECTED: 'admin_company_attach_rejected',
  ADMIN_AI_USED: 'admin_ai_used',
  ADMIN_MEET_NOTIFIED: 'admin_meet_notified',
};

const normalizeComparable = (val) => {
  if (val === undefined || val === null) return '';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (Array.isArray(val)) {
    return val
      .map((item) => normalizeComparable(item))
      .filter(Boolean)
      .join(', ');
  }
  return String(val).trim();
};

const formatDisplayValue = (val) => {
  if (val === undefined || val === null) return null;
  if (typeof val === 'boolean') return val ? 'Да' : 'Нет';
  if (Array.isArray(val)) {
    const items = val.map((item) => String(item ?? '').trim()).filter(Boolean);
    return items.length ? items.join(', ') : null;
  }
  const str = String(val).trim();
  return str.length ? str : null;
};

// Вычисляет diff «было → стало» по декларативному списку полей.
export const buildChanges = (beforeObj = {}, afterObj = {}, fields = []) => {
  const changes = [];
  for (const field of fields) {
    const rawBefore = field.get ? field.get(beforeObj) : beforeObj?.[field.key];
    const rawAfter = field.get ? field.get(afterObj) : afterObj?.[field.key];

    const cmpBefore = normalizeComparable(rawBefore);
    const cmpAfter = normalizeComparable(rawAfter);
    if (cmpBefore === cmpAfter) continue;

    const before = field.format ? field.format(rawBefore) : formatDisplayValue(rawBefore);
    const after = field.format ? field.format(rawAfter) : formatDisplayValue(rawAfter);

    changes.push({
      field: field.key,
      label: field.label,
      before: before ?? null,
      after: after ?? null,
    });
  }
  return changes;
};

export const buildCarSlug = (car) => {
  if (!car?.id) return null;
  const brandLetter = String(car.brand || '').substring(0, 1);
  const modelLetter = String(car.model || '').substring(0, 1);
  return `${brandLetter}${modelLetter}_${car.id}`;
};

// Записывает событие в журнал. Fire-and-forget: любые ошибки логируются,
// но НЕ пробрасываются — журнал не должен ломать основную операцию.
export const logEvent = async (type, {chatId = null, payload = null} = {}) => {
  try {
    await Events.create({type, chatId, payload});
  } catch (error) {
    console.error(`Не удалось записать событие ${type}:`, error.message);
  }
};

// Keyset-пагинация по (createdAt DESC, id DESC).
// cursor — строка "createdAtISO|id" из предыдущей страницы (nextCursor).
const decodeCursor = (cursor) => {
  if (!cursor) return null;
  const idx = String(cursor).lastIndexOf('|');
  if (idx === -1) return null;
  const createdAt = new Date(String(cursor).slice(0, idx));
  const id = Number(String(cursor).slice(idx + 1));
  if (isNaN(createdAt.getTime()) || !Number.isInteger(id)) return null;
  return {createdAt, id};
};

const encodeCursor = (event) => `${new Date(event.createdAt).toISOString()}|${event.id}`;

const serializeUserRef = (u) => {
  if (!u) return null;
  return {
    id: u.id,
    chatId: u.chatId,
    name: u.name || null,
    email: u.email || null,
    telegramUsername: u.telegramUsername || null,
    instagram: u.instagram || null,
    color: u.color || null,
  };
};

export const listEvents = async ({cursor, limit = 15, type = null, types = null} = {}) => {
  const take = Math.min(Math.max(Number(limit) || 15, 1), 50);
  const decoded = decodeCursor(cursor);
  const validTypes = new Set(Object.values(EVENT_TYPES));

  const conditions = [];
  if (types) {
    const parsedTypes = String(types)
      .split(',')
      .map((t) => t.trim())
      .filter((t) => validTypes.has(t));
    if (parsedTypes.length > 0) {
      conditions.push({type: {[Op.in]: parsedTypes}});
    }
  } else if (type && validTypes.has(type)) {
    conditions.push({type});
  }
  if (decoded) {
    conditions.push({
      [Op.or]: [
        {createdAt: {[Op.lt]: decoded.createdAt}},
        {createdAt: decoded.createdAt, id: {[Op.lt]: decoded.id}},
      ],
    });
  }

  const where = conditions.length > 1
    ? {[Op.and]: conditions}
    : (conditions[0] || {});

  const rows = await Events.findAll({
    where,
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: take + 1, // +1 — чтобы понять, есть ли ещё
  });

  const hasMore = rows.length > take;
  const events = hasMore ? rows.slice(0, take) : rows;
  const nextCursor = hasMore ? encodeCursor(events[events.length - 1]) : null;

  // Батч-подгрузка акторов и целевых пользователей (одним запросом)
  const chatIdSet = new Set();
  const carIds = new Set();
  const carNumbers = new Set();

  for (const e of events) {
    if (e.chatId != null) chatIdSet.add(String(e.chatId));
    if (e.payload?.targetChatId != null) chatIdSet.add(String(e.payload.targetChatId));
    if (e.payload?.carId != null && Number.isInteger(Number(e.payload.carId))) {
      carIds.add(Number(e.payload.carId));
    } else if (
      (e.type === EVENT_TYPES.CAR_ADDED || e.type === EVENT_TYPES.CAR_UPDATED) &&
      e.payload?.number
    ) {
      carNumbers.add(String(e.payload.number).trim());
    }
  }

  const [usersList, carsList] = await Promise.all([
    chatIdSet.size
      ? Users.findAll({
          where: {chatId: {[Op.in]: [...chatIdSet]}},
          attributes: ['id', 'chatId', 'name', 'email', 'telegramUsername', 'instagram', 'color'],
        }).catch(() => [])
      : [],
    carIds.size || carNumbers.size
      ? Cars.findAll({
          where: {
            [Op.or]: [
              ...(carIds.size ? [{id: {[Op.in]: [...carIds]}}] : []),
              ...(carNumbers.size ? [{number: {[Op.in]: [...carNumbers]}}] : []),
            ],
          },
          attributes: ['id', 'brand', 'model', 'year', 'number', 'note', 'drive2'],
        }).catch(() => [])
      : [],
  ]);

  const usersByChatId = new Map(usersList.map((u) => [String(u.chatId), serializeUserRef(u)]));
  const carsById = new Map(carsList.map((c) => [Number(c.id), c]));
  const carsByNumber = new Map(
    carsList.filter((c) => c.number).map((c) => [String(c.number).trim().toLowerCase(), c])
  );

  return {
    events: events.map((e) => {
      const payload = e.payload && typeof e.payload === 'object' ? {...e.payload} : e.payload;
      const actor = e.chatId != null ? usersByChatId.get(String(e.chatId)) ?? null : null;
      const targetUser =
        payload?.targetChatId != null
          ? usersByChatId.get(String(payload.targetChatId)) ?? null
          : null;

      // Обогащаем старые/текущие события по авто актуальной ссылкой и деталями, если авто существует
      let carRef = null;
      if (payload && typeof payload === 'object') {
        const matchedCar =
          (payload.carId != null ? carsById.get(Number(payload.carId)) : null) ||
          (payload.number ? carsByNumber.get(String(payload.number).trim().toLowerCase()) : null);
        if (matchedCar) {
          carRef = {
            id: matchedCar.id,
            slug: buildCarSlug(matchedCar),
            brand: matchedCar.brand,
            model: matchedCar.model,
            year: matchedCar.year,
            number: matchedCar.number,
            note: matchedCar.note || null,
            drive2: matchedCar.drive2 || null,
          };
        }
      }

      return {
        id: e.id,
        type: e.type,
        chatId: e.chatId,
        payload,
        actor,
        targetUser,
        carRef,
        createdAt: e.createdAt,
      };
    }),
    nextCursor,
    hasMore,
  };
};
