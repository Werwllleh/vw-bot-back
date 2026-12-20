import {Op} from 'sequelize';
import {normalizeCarNumber} from './cars.js';
import sequelize from '../db.js';
import {Roles, UserRoles, Users, UserCompanies, Cars, CarsImages} from '../models.js';
import {deleteFile} from './upload.js';

// Значения ролей. Хранятся в таблице roles.value, назначаются через userRoles (M2M).
// Верхний регистр — совместимость с уже существующими в БД ролями USER/ADMIN.
export const ROLES = {
  USER: 'USER',
  CONTENT_MANAGER: 'CONTENT_MANAGER',
  ADMIN: 'ADMIN',
  SUPERADMIN: 'SUPERADMIN',
};

// Приводит роль из запроса к каноническому виду (фронт может слать в любом регистре).
export const normalizeRole = (role) => (role == null ? role : String(role).toUpperCase());

// Роли, дающие доступ в админку (контент-уровень и выше).
export const CONTENT_LEVEL = [ROLES.CONTENT_MANAGER, ROLES.ADMIN, ROLES.SUPERADMIN];

// Роли полного администрирования (пользователи, партнёры, настройки).
export const ADMIN_LEVEL = [ROLES.ADMIN, ROLES.SUPERADMIN];

// Описания для сидирования справочника ролей.
export const ROLE_DESCRIPTIONS = {
  [ROLES.USER]: 'Обычный пользователь',
  [ROLES.CONTENT_MANAGER]: 'Контент-менеджер (блог, слайдер, товары, встреча, медиа)',
  [ROLES.ADMIN]: 'Администратор',
  [ROLES.SUPERADMIN]: 'Супер-администратор',
};

// chatId из .env, который всегда считается супер-админом.
export const isSuperadminChat = (chatId) =>
  chatId != null &&
  process.env.ADMIN != null &&
  String(chatId) === String(process.env.ADMIN);

// Эффективные роли: роли из БД + гарантированный superadmin для env-ADMIN.
const withEffectiveRoles = (chatId, dbRoleValues = []) => {
  const set = new Set(dbRoleValues);
  if (isSuperadminChat(chatId)) set.add(ROLES.SUPERADMIN);
  return [...set];
};

// Пользователь с его эффективными ролями по chatId. null — если пользователя нет.
export const getUserWithRoles = async (chatId) => {
  const user = await Users.findOne({
    where: {chatId},
    include: [{model: Roles, through: {attributes: []}}],
  });

  if (!user) return null;

  const dbRoleValues = (user.roles || []).map((r) => r.value);

  // self-heal: env-ADMIN всегда superadmin — если строки в БД ещё нет, создаём.
  // Так роль материализуется при первом же обращении после логина, даже если
  // на момент migrate пользователь ещё не был создан.
  if (isSuperadminChat(user.chatId) && !dbRoleValues.includes(ROLES.SUPERADMIN)) {
    try {
      const superRole = await Roles.findOne({where: {value: ROLES.SUPERADMIN}});
      if (superRole) {
        await UserRoles.findOrCreate({
          where: {userId: user.id, roleId: superRole.id},
          defaults: {userId: user.id, roleId: superRole.id},
        });
        dbRoleValues.push(ROLES.SUPERADMIN);
      }
    } catch (err) {
      console.error('Не удалось материализовать роль superadmin для ADMIN:', err.message);
    }
  }

  return {
    id: user.id,
    chatId: user.chatId,
    name: user.name,
    roles: withEffectiveRoles(user.chatId, dbRoleValues),
  };
};

// Заменяет набор ролей пользователя ровно на [role] (delete + insert в userRoles).
// Возвращает обновлённого пользователя с ролями. Бросает Error с кодом-строкой.
export const setUserRole = async (chatId, roleInput) => {
  const role = normalizeRole(roleInput);
  if (!Object.values(ROLES).includes(role)) {
    throw new Error('INVALID_ROLE');
  }

  // env-ADMIN нельзя понизить ниже superadmin.
  if (isSuperadminChat(chatId) && role !== ROLES.SUPERADMIN) {
    throw new Error('CANNOT_DEMOTE_SUPERADMIN');
  }

  const user = await Users.findOne({where: {chatId}});
  if (!user) throw new Error('USER_NOT_FOUND');

  const roleRow = await Roles.findOne({where: {value: role}});
  if (!roleRow) throw new Error('ROLE_NOT_SEEDED');

  await sequelize.transaction(async (t) => {
    await UserRoles.destroy({where: {userId: user.id}, transaction: t});
    await UserRoles.create({userId: user.id, roleId: roleRow.id}, {transaction: t});
  });

  return getUserWithRoles(chatId);
};

// Список пользователей с ролями, авто и прикреплёнными компаниями. Поиск по chatId, имени, email, instagram.
export const listUsers = async ({search} = {}) => {
  const where = {};

  if (search && String(search).trim()) {
    const term = String(search).trim();
    const or = [
      {name: {[Op.iLike]: `%${term}%`}},
      {email: {[Op.iLike]: `%${term}%`}},
      {instagram: {[Op.iLike]: `%${term}%`}},
      {telegramUsername: {[Op.iLike]: `%${term.replace(/^@+/, '')}%`}},
      {adminNote: {[Op.iLike]: `%${term}%`}},
    ];
    // chatId — BIGINT; ищем по нему только если запрос состоит из цифр.
    if (/^\d+$/.test(term)) {
      or.push(sequelize.where(sequelize.cast(sequelize.col('users.chatId'), 'text'), {[Op.like]: `%${term}%`}));
    }
    where[Op.or] = or;
  }

  const users = await Users.findAll({
    where,
    include: [
      {model: Roles, through: {attributes: []}},
      {model: UserCompanies, as: 'companies'},
      {
        model: Cars,
        attributes: ['id', 'brand', 'model', 'year', 'number', 'note', 'drive2'],
        include: [{model: CarsImages, attributes: ['id', 'source', 'isMain', 'focalX', 'focalY']}],
      },
    ],
    order: [['id', 'DESC']],
  });

  return users.map((user) => {
    const cars = (user.cars || []).map((car) => ({
      id: car.id,
      brand: car.brand,
      model: car.model,
      year: car.year,
      number: car.number,
      note: car.note || '',
      drive2: car.drive2 || '',
      images: [...(car.carsImages || [])]
        .sort((a, b) => (b.isMain ? 1 : 0) - (a.isMain ? 1 : 0) || a.id - b.id)
        .map((img) => ({
          id: img.id,
          source: img.source,
          isMain: Boolean(img.isMain),
          focalX: typeof img.focalX === 'number' ? img.focalX : 50,
          focalY: typeof img.focalY === 'number' ? img.focalY : 50,
        })),
    }));

    return {
      id: user.id,
      chatId: user.chatId,
      name: user.name,
      email: user.email || '',
      instagram: user.instagram || '',
      telegramUsername: user.telegramUsername || '',
      adminNote: user.adminNote || '',
      avatar: user.avatar || '',
      avatarSource: user.avatarSource || '',
      color: user.color || '',
      banned: Boolean(user.banned),
      banReason: user.banReason || '',
      createdAt: user.createdAt,
      roles: withEffectiveRoles(user.chatId, (user.roles || []).map((r) => r.value)),
      companies: (user.companies || []).map((c) => c.companyId),
      cars,
      carsCount: cars.length,
    };
  });
};

// Обновление данных пользователя и статуса блокировки из админ-панели.
export const updateAdminUser = async (chatId, data = {}, actorChatId) => {
  const user = await Users.findOne({
    where: {chatId},
    include: [{model: Roles, through: {attributes: []}}],
  });
  if (!user) throw new Error('USER_NOT_FOUND');

  const targetRoles = withEffectiveRoles(user.chatId, (user.roles || []).map((r) => r.value));
  const willBan = data.banned === true;

  if (willBan && targetRoles.includes(ROLES.SUPERADMIN)) {
    throw new Error('CANNOT_BAN_SUPERADMIN');
  }
  if (willBan && actorChatId != null && String(actorChatId) === String(user.chatId)) {
    throw new Error('CANNOT_BAN_SELF');
  }

  const patch = {};
  if (typeof data.name === 'string') patch.name = data.name.trim();
  if (typeof data.email === 'string') patch.email = data.email.trim() || null;
  if (typeof data.instagram === 'string') patch.instagram = data.instagram.trim() || null;
  if (typeof data.telegramUsername === 'string') {
    patch.telegramUsername = data.telegramUsername.trim().replace(/^@+/, '') || null;
  }
  if (typeof data.adminNote === 'string') patch.adminNote = data.adminNote.trim() || null;
  if (typeof data.color === 'string') patch.color = data.color.trim() || null;
  if (typeof data.banned === 'boolean') {
    patch.banned = data.banned;
    patch.banReason = data.banned ? (String(data.banReason || '').trim() || null) : null;
  } else if (typeof data.banReason === 'string' && user.banned) {
    patch.banReason = data.banReason.trim() || null;
  }

  await user.update(patch);

  return {
    id: user.id,
    chatId: user.chatId,
    name: user.name,
    email: user.email || '',
    instagram: user.instagram || '',
    telegramUsername: user.telegramUsername || '',
    adminNote: user.adminNote || '',
    avatar: user.avatar || '',
    avatarSource: user.avatarSource || '',
    color: user.color || '',
    banned: Boolean(user.banned),
    banReason: user.banReason || '',
    roles: targetRoles,
  };
};

// Обновление данных автомобиля администратором.
export const updateUserCarAdmin = async (chatId, carId, data = {}) => {
  const car = await Cars.findOne({
    where: {id: carId, chatId},
    include: [{model: CarsImages, attributes: ['id', 'source', 'isMain', 'focalX', 'focalY']}],
  });
  if (!car) throw new Error('CAR_NOT_FOUND');

  const patch = {};
  if (typeof data.brand === 'string' && data.brand.trim()) patch.brand = data.brand.trim();
  if (typeof data.model === 'string' && data.model.trim()) patch.model = data.model.trim();
  if (data.year !== undefined) patch.year = data.year === '' || data.year === null ? null : String(data.year).trim();
  if (typeof data.number === 'string') patch.number = normalizeCarNumber(data.number) || null;
  if (typeof data.note === 'string') patch.note = data.note.trim() || null;
  if (typeof data.drive2 === 'string') patch.drive2 = data.drive2.trim() || null;

  await car.update(patch);

  return {
    id: car.id,
    brand: car.brand,
    model: car.model,
    year: car.year,
    number: car.number,
    note: car.note || '',
    drive2: car.drive2 || '',
    images: [...(car.carsImages || [])]
      .sort((a, b) => (b.isMain ? 1 : 0) - (a.isMain ? 1 : 0) || a.id - b.id)
      .map((img) => ({
        id: img.id,
        source: img.source,
        isMain: Boolean(img.isMain),
        focalX: typeof img.focalX === 'number' ? img.focalX : 50,
        focalY: typeof img.focalY === 'number' ? img.focalY : 50,
      })),
  };
};

// Удаление фото автомобиля администратором.
export const deleteUserCarImageAdmin = async (chatId, carId, imageId) => {
  const car = await Cars.findOne({where: {id: carId, chatId}});
  if (!car) throw new Error('CAR_NOT_FOUND');

  const img = await CarsImages.findOne({where: {id: imageId, carId: car.id}});
  if (!img) throw new Error('IMAGE_NOT_FOUND');

  if (img.source) {
    try {
      await deleteFile(img.source);
    } catch {
      // не блокируем удаление записи в БД, если файла уже нет на диске
    }
  }
  await img.destroy();
  return {deleted: true, imageId: Number(imageId)};
};

// Удаление авто пользователя администратором.
export const deleteUserCarAdmin = async (chatId, carId) => {
  const car = await Cars.findOne({where: {id: carId, chatId}});
  if (!car) throw new Error('CAR_NOT_FOUND');
  await car.destroy();
  return {deleted: true, carId: Number(carId)};
};
