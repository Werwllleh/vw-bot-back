import express from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import {authenticateAccessToken, generateInternalAdminToken, requireRole} from '../services/auth.js';
import {revalidateByCollection, revalidateByGlobal, revalidateFrontends} from '../services/revalidate.js';
import {
  ROLES,
  CONTENT_LEVEL,
  ADMIN_LEVEL,
  setUserRole,
  listUsers,
  updateAdminUser,
  updateUserCarAdmin,
  deleteUserCarImageAdmin,
  deleteUserCarAdmin,
} from '../services/roles.js';
import {
  attachCompany,
  detachCompany,
  listAttachRequests,
  approveAttachRequest,
  rejectAttachRequest,
  getPendingAttachRequestsCount,
} from '../services/companies.js';
import {
  listCarTransferRequests,
  approveCarTransferRequest,
  rejectCarTransferRequest,
  getPendingCarTransferRequestsCount,
} from '../services/car-transfer-requests.js';
import {getPartnersCount, getUserCompanyInfo} from '../services/cms.js';
import {listEvents, logEvent, EVENT_TYPES, buildChanges, buildCarSlug} from '../services/events.js';
import {fileProcessing} from '../services/upload.js';
import {addCarImage} from '../services/cars.js';
import {Op} from 'sequelize';
import {Users, Cars, CarsImages, Roles} from '../models.js';
import {CMS_API} from '../utils/consts.js';
import {generateBlogArticle, generateRichText, logAiUsage} from '../services/blog-ai.js';
import {broadcastMeetNotification, getMeetNotificationStats} from '../services/notifications.js';
import {getAllBlogViewsMap} from '../services/blog-views.js';
import {getAllPartnersStatsMap, getPartnerDetailedStats} from '../services/partner-stats.js';
import {aiLimiter} from '../functions/rateLimit.js';

export const adminRouter = express.Router();

// Все /admin/* требуют валидный access-токен.
adminRouter.use('/admin', authenticateAccessToken);

// Маппинг доменных ошибок сервисов в HTTP-ответы.
const ERROR_STATUS = {
  INVALID_ROLE: [400, 'Недопустимая роль'],
  CANNOT_DEMOTE_SUPERADMIN: [403, 'Нельзя понизить главного супер-администратора'],
  USER_NOT_FOUND: [404, 'Пользователь не найден'],
  ROLE_NOT_SEEDED: [500, 'Роль не найдена в справочнике — запустите миграции'],
  INVALID_COMPANY_ID: [400, 'Некорректный companyId'],
  COMPANY_NOT_FOUND: [404, 'Компания не найдена в CMS'],
  CANNOT_BAN_SUPERADMIN: [403, 'Нельзя заблокировать супер-администратора'],
  CANNOT_BAN_SELF: [400, 'Нельзя заблокировать самого себя'],
  CAR_NOT_FOUND: [404, 'Автомобиль не найден'],
  IMAGE_NOT_FOUND: [404, 'Фото не найдено'],
  INVALID_REQUEST_ID: [400, 'Некорректный id заявки'],
  REQUEST_NOT_FOUND: [404, 'Заявка не найдена'],
  REQUEST_ALREADY_PROCESSED: [409, 'Заявка уже обработана'],
};

const handleError = (res, err) => {
  const mapped = ERROR_STATUS[err.message];
  if (mapped) return res.status(mapped[0]).json({error: mapped[1]});
  console.error('admin route error:', err);
  return res.status(500).json({error: 'internal error'});
};

// Эффективные роли текущего пользователя (для гейта фронта).
adminRouter.get('/admin/me', requireRole(...CONTENT_LEVEL), (req, res) => {
  res.status(200).json({user: req.currentUser});
});

// Журнал событий для дашборда (keyset-пагинация по 15).
adminRouter.get('/admin/events', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const result = await listEvents({
      cursor: req.query.cursor,
      limit: req.query.limit,
      type: req.query.type,
      types: req.query.types,
    });
    res.status(200).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Статистика для дашборда: пользователи, авто, партнёры + сводка CMS.
adminRouter.get('/admin/stats', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const internalToken = await generateInternalAdminToken(
      req.currentUser?.roles?.includes(ROLES.SUPERADMIN) ? ROLES.SUPERADMIN : ROLES.ADMIN
    );
    const [users, cars, partners, pendingAttachRequests, pendingCarTransferRequests, notifications, cmsRes] = await Promise.all([
      Users.count(),
      Cars.count(),
      getPartnersCount(),
      getPendingAttachRequestsCount(),
      getPendingCarTransferRequestsCount(),
      getMeetNotificationStats().catch(() => null),
      fetch(`${CMS_API}/api/admin-cms/stats`, {
        headers: { Authorization: `Bearer ${internalToken}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    res.status(200).json({users, cars, partners, pendingAttachRequests, pendingCarTransferRequests, notifications, cms: cmsRes});
  } catch (err) {
    handleError(res, err);
  }
});

// Список пользователей с ролями и компаниями. Поиск по chatId и имени.
adminRouter.get('/admin/users', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const users = await listUsers({search: req.query.search});
    res.status(200).json({users});
  } catch (err) {
    handleError(res, err);
  }
});

// Редактирование профиля и блокировка пользователя — admin|superadmin.
adminRouter.patch('/admin/users/:chatId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const beforeUser = await Users.findOne({where: {chatId: req.params.chatId}}).catch(() => null);
    const beforeSnapshot = beforeUser
      ? {
          name: beforeUser.name,
          email: beforeUser.email,
          instagram: beforeUser.instagram,
          telegramUsername: beforeUser.telegramUsername,
          adminNote: beforeUser.adminNote,
          banned: Boolean(beforeUser.banned),
          banReason: beforeUser.banReason,
        }
      : null;

    const user = await updateAdminUser(req.params.chatId, req.body || {}, req.currentUser?.chatId);

    const changes = beforeSnapshot
      ? buildChanges(beforeSnapshot, user, [
          {key: 'name', label: 'Имя'},
          {key: 'email', label: 'Email'},
          {key: 'instagram', label: 'Instagram'},
          {key: 'telegramUsername', label: 'Telegram'},
          {key: 'adminNote', label: 'Заметка админа'},
          {key: 'banned', label: 'Блокировка', format: (v) => (v ? 'Заблокирован' : 'Активен')},
          {key: 'banReason', label: 'Причина блокировки'},
        ])
      : [];

    if (changes.length > 0) {
      await logEvent(EVENT_TYPES.ADMIN_USER_UPDATED, {
        chatId: req.currentUser?.chatId ?? null,
        payload: {
          targetChatId: user.chatId,
          targetName: user.name,
          banned: Boolean(user.banned),
          banReason: user.banReason || null,
          changes,
        },
      });
    }

    res.status(200).json({user});
  } catch (err) {
    handleError(res, err);
  }
});

// Список всех автомобилей для админки (с владельцем и фото) — admin|superadmin.
adminRouter.get('/admin/cars', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const brand = String(req.query.brand || '').trim();
    const hasPhotos = String(req.query.hasPhotos || '').trim();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 40));

    const where = {};
    if (brand) {
      where.brand = {[Op.iLike]: brand};
    }

    const allCars = await Cars.findAll({
      where,
      include: [
        {
          model: Users,
          attributes: ['id', 'chatId', 'name', 'telegramUsername', 'email', 'avatar', 'color', 'banned'],
        },
        {
          model: CarsImages,
          attributes: ['id', 'source', 'isMain', 'focalX', 'focalY'],
        },
      ],
      order: [['id', 'DESC']],
    });

    const brandsSet = new Set();
    for (const c of allCars) {
      if (c.brand) brandsSet.add(String(c.brand).trim());
    }

    let filtered = allCars;
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter((c) => {
        const hay = [
          c.brand,
          c.model,
          c.number,
          c.year,
          c.note,
          c.user?.name,
          c.user?.telegramUsername,
          c.user?.email,
          c.chatId,
        ]
          .filter((v) => v !== null && v !== undefined)
          .join(' ')
          .toLowerCase();
        return hay.includes(q);
      });
    }

    if (hasPhotos === 'yes') {
      filtered = filtered.filter((c) => Array.isArray(c.carsImages) && c.carsImages.length > 0);
    } else if (hasPhotos === 'no') {
      filtered = filtered.filter((c) => !Array.isArray(c.carsImages) || c.carsImages.length === 0);
    }

    const total = filtered.length;
    const offset = (page - 1) * limit;
    const cars = filtered.slice(offset, offset + limit).map((c) => ({
      id: c.id,
      brand: c.brand,
      model: c.model,
      year: c.year,
      number: c.number,
      note: c.note,
      drive2: c.drive2,
      chatId: String(c.chatId),
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      carsImages: [...(c.carsImages || [])]
        .sort((a, b) => Number(Boolean(b.isMain)) - Number(Boolean(a.isMain)) || a.id - b.id)
        .map((img) => ({
          id: img.id,
          source: img.source,
          isMain: Boolean(img.isMain),
          focalX: img.focalX,
          focalY: img.focalY,
        })),
      user: c.user
        ? {
            id: c.user.id,
            chatId: String(c.user.chatId),
            name: c.user.name,
            telegramUsername: c.user.telegramUsername,
            email: c.user.email,
            avatar: c.user.avatar,
            color: c.user.color,
            banned: Boolean(c.user.banned),
          }
        : null,
    }));

    res.status(200).json({
      cars,
      total,
      page,
      limit,
      brands: Array.from(brandsSet).sort((a, b) => a.localeCompare(b, 'ru')),
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Перепривязка автомобиля к другому пользователю — admin|superadmin.
adminRouter.patch('/admin/cars/:carId/owner', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const carId = Number(req.params.carId);
    const newChatIdRaw = req.body?.newChatId;
    if (!Number.isInteger(carId) || carId <= 0) {
      return res.status(400).json({error: 'Некорректный ID автомобиля'});
    }
    if (newChatIdRaw === undefined || newChatIdRaw === null || String(newChatIdRaw).trim() === '') {
      return res.status(400).json({error: 'Укажите нового владельца'});
    }

    const car = await Cars.findByPk(carId);
    if (!car) return res.status(404).json({error: 'Автомобиль не найден'});

    const newOwner = await Users.findOne({where: {chatId: String(newChatIdRaw).trim()}});
    if (!newOwner) return res.status(404).json({error: 'Новый владелец не найден'});

    const prevChatId = String(car.chatId);
    const nextChatId = String(newOwner.chatId);
    if (prevChatId === nextChatId) {
      return res.status(200).json({car, changed: false});
    }

    const prevOwner = await Users.findOne({
      where: {chatId: prevChatId},
      attributes: ['chatId', 'name', 'telegramUsername'],
    }).catch(() => null);

    car.chatId = newOwner.chatId;
    await car.save();

    await logEvent(EVENT_TYPES.ADMIN_CAR_OWNER_CHANGED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        carId: car.id,
        slug: buildCarSlug(car),
        brand: car.brand,
        model: car.model,
        year: car.year || null,
        number: car.number || null,
        prevChatId,
        prevOwnerName: prevOwner?.name || null,
        newChatId: nextChatId,
        newOwnerName: newOwner.name || null,
      },
    });

    res.status(200).json({
      car: {
        ...car.toJSON(),
        chatId: nextChatId,
      },
      owner: {
        id: newOwner.id,
        chatId: nextChatId,
        name: newOwner.name,
        telegramUsername: newOwner.telegramUsername,
        email: newOwner.email,
        avatar: newOwner.avatar,
        color: newOwner.color,
        banned: Boolean(newOwner.banned),
      },
      changed: true,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Редактирование авто пользователя — admin|superadmin.
adminRouter.patch('/admin/users/:chatId/cars/:carId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const beforeCar = await Cars.findOne({where: {id: req.params.carId, chatId: req.params.chatId}}).catch(() => null);
    const beforeSnapshot = beforeCar
      ? {
          brand: beforeCar.brand,
          model: beforeCar.model,
          year: beforeCar.year,
          number: beforeCar.number,
          note: beforeCar.note,
          drive2: beforeCar.drive2,
        }
      : null;

    const car = await updateUserCarAdmin(req.params.chatId, req.params.carId, req.body || {});

    const changes = beforeSnapshot
      ? buildChanges(beforeSnapshot, car, [
          {key: 'brand', label: 'Марка'},
          {key: 'model', label: 'Модель'},
          {key: 'year', label: 'Год выпуска'},
          {key: 'number', label: 'Госномер'},
          {key: 'note', label: 'Описание'},
          {key: 'drive2', label: 'Drive2'},
        ])
      : [];

    if (changes.length > 0) {
      await logEvent(EVENT_TYPES.ADMIN_CAR_UPDATED, {
        chatId: req.currentUser?.chatId ?? null,
        payload: {
          targetChatId: req.params.chatId,
          carId: car.id,
          slug: buildCarSlug(car),
          brand: car.brand,
          model: car.model,
          year: car.year || null,
          number: car.number || null,
          changes,
        },
      });
    }

    res.status(200).json({car});
  } catch (err) {
    handleError(res, err);
  }
});

// Загрузка фото авто пользователя — admin|superadmin.
adminRouter.post('/admin/users/:chatId/cars/:carId/images', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const car = await Cars.findOne({where: {id: req.params.carId, chatId: req.params.chatId}});
    if (!car) return res.status(404).json({error: 'Автомобиль не найден'});
    if (!req.files || !Object.keys(req.files).length) {
      return res.status(400).json({error: 'Файлы не переданы'});
    }
    const raw = Object.values(req.files)[0];
    const filesArray = Array.isArray(raw) ? raw : [raw];
    const created = [];
    for (const file of filesArray) {
      const processed = await fileProcessing(file);
      if (processed?.filename) {
        const img = await addCarImage(car.id, processed.filename);
        created.push({id: img.id, source: img.source});
      }
    }
    if (created.length > 0) {
      await logEvent(EVENT_TYPES.ADMIN_CAR_UPDATED, {
        chatId: req.currentUser?.chatId ?? null,
        payload: {
          action: 'images_added',
          targetChatId: req.params.chatId,
          carId: car.id,
          slug: buildCarSlug(car),
          brand: car.brand,
          model: car.model,
          year: car.year || null,
          number: car.number || null,
          addedCount: created.length,
        },
      });
    }
    res.status(201).json({images: created});
  } catch (err) {
    handleError(res, err);
  }
});

// Удаление фото авто пользователя — admin|superadmin.
adminRouter.delete('/admin/users/:chatId/cars/:carId/images/:imageId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const car = await Cars.findOne({where: {id: req.params.carId, chatId: req.params.chatId}}).catch(() => null);
    const result = await deleteUserCarImageAdmin(req.params.chatId, req.params.carId, req.params.imageId);
    if (car) {
      await logEvent(EVENT_TYPES.ADMIN_CAR_UPDATED, {
        chatId: req.currentUser?.chatId ?? null,
        payload: {
          action: 'image_deleted',
          targetChatId: req.params.chatId,
          carId: car.id,
          slug: buildCarSlug(car),
          brand: car.brand,
          model: car.model,
          year: car.year || null,
          number: car.number || null,
          imageId: Number(req.params.imageId),
        },
      });
    }
    res.status(200).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Поворот фото авто на 90/180/270° — admin|superadmin.
adminRouter.post('/admin/cars/:carId/images/:imageId/rotate', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const carId = Number(req.params.carId);
    const imageId = Number(req.params.imageId);
    const rawAngle = Number(req.body?.angle ?? 90);
    const normAngle = ((rawAngle % 360) + 360) % 360;

    if (!Number.isInteger(carId) || carId <= 0 || !Number.isInteger(imageId) || imageId <= 0) {
      return res.status(400).json({error: 'Некорректные параметры фото или авто'});
    }
    if (![90, 180, 270].includes(normAngle)) {
      return res.status(400).json({error: 'Допустимые углы поворота: 90, 180, 270'});
    }

    const [car, img] = await Promise.all([
      Cars.findByPk(carId),
      CarsImages.findOne({where: {id: imageId, carId}}),
    ]);
    if (!car) return res.status(404).json({error: 'Автомобиль не найден'});
    if (!img) return res.status(404).json({error: 'Фото не найдено'});

    const imagesDir = process.env.IMAGES_DIR;
    if (!imagesDir) {
      return res.status(500).json({error: 'Не настроена директория изображений'});
    }

    const oldFileName = path.basename(String(img.source || ''));
    const oldPath = path.join(imagesDir, oldFileName);
    if (!oldFileName || !fs.existsSync(oldPath)) {
      return res.status(404).json({error: 'Исходный файл изображения не найден'});
    }

    const newFileName = `${crypto.randomUUID()}.webp`;
    const newPath = path.join(imagesDir, newFileName);

    await sharp(oldPath)
      .rotate(normAngle)
      .webp({quality: 90})
      .toFile(newPath);

    // Пересчитываем фокусную точку под новый поворот
    const prevX = Number.isFinite(Number(img.focalX)) ? Number(img.focalX) : 50;
    const prevY = Number.isFinite(Number(img.focalY)) ? Number(img.focalY) : 50;
    let nextX = prevX;
    let nextY = prevY;
    if (normAngle === 90) {
      nextX = 100 - prevY;
      nextY = prevX;
    } else if (normAngle === 180) {
      nextX = 100 - prevX;
      nextY = 100 - prevY;
    } else if (normAngle === 270) {
      nextX = prevY;
      nextY = 100 - prevX;
    }
    nextX = Math.max(0, Math.min(100, Math.round(nextX)));
    nextY = Math.max(0, Math.min(100, Math.round(nextY)));

    await img.update({source: newFileName, focalX: nextX, focalY: nextY});
    fs.promises.unlink(oldPath).catch(() => {});

    const slug = buildCarSlug(car);
    await logEvent(EVENT_TYPES.ADMIN_CAR_UPDATED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        action: 'image_rotated',
        targetChatId: String(car.chatId),
        carId: car.id,
        slug,
        brand: car.brand,
        model: car.model,
        year: car.year || null,
        number: car.number || null,
        imageId: img.id,
        angle: normAngle,
      },
    });

    revalidateFrontends({paths: ['/cars', `/cars/${slug}`]}).catch(() => {});

    return res.status(200).json({
      image: {
        id: img.id,
        source: newFileName,
        isMain: Boolean(img.isMain),
        focalX: nextX,
        focalY: nextY,
      },
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Удаление авто пользователя — admin|superadmin.
adminRouter.delete('/admin/users/:chatId/cars/:carId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const beforeCar = await Cars.findOne({where: {id: req.params.carId, chatId: req.params.chatId}}).catch(() => null);
    const result = await deleteUserCarAdmin(req.params.chatId, req.params.carId);
    await logEvent(EVENT_TYPES.ADMIN_CAR_DELETED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        targetChatId: req.params.chatId,
        carId: Number(req.params.carId),
        brand: beforeCar?.brand || null,
        model: beforeCar?.model || null,
        year: beforeCar?.year || null,
        number: beforeCar?.number || null,
        note: beforeCar?.note || null,
      },
    });
    res.status(200).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Назначение роли — только superadmin.
adminRouter.post('/admin/roles', requireRole(ROLES.SUPERADMIN), async (req, res) => {
  const {chatId, role} = req.body || {};
  if (chatId == null || !role) {
    return res.status(400).json({error: 'chatId и role обязательны'});
  }
  try {
    const prevUser = await Users.findOne({
      where: {chatId},
      include: [{model: Roles, through: {attributes: []}}],
    }).catch(() => null);
    const previousRoles = (prevUser?.roles || []).map((r) => r.value);

    const user = await setUserRole(chatId, role);

    await logEvent(EVENT_TYPES.ADMIN_ROLE_CHANGED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        targetChatId: chatId,
        targetName: user?.name || prevUser?.name || null,
        previousRole: previousRoles[0] || 'user',
        newRole: role,
        changes: [
          {
            field: 'role',
            label: 'Роль',
            before: previousRoles[0] || 'user',
            after: role,
          },
        ],
      },
    });

    res.status(200).json({user});
  } catch (err) {
    handleError(res, err);
  }
});

// Прикрепление компании — admin|superadmin.
adminRouter.post('/admin/companies/attach', requireRole(...ADMIN_LEVEL), async (req, res) => {
  const {chatId, companyId} = req.body || {};
  if (chatId == null || companyId == null) {
    return res.status(400).json({error: 'chatId и companyId обязательны'});
  }
  try {
    const result = await attachCompany(chatId, companyId);
    const company = await getUserCompanyInfo(Number(companyId)).catch(() => null);
    await logEvent(EVENT_TYPES.ADMIN_COMPANY_ATTACHED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        targetChatId: chatId,
        companyId: Number(companyId),
        title: company?.title || null,
        slug: company?.slug || null,
      },
    });
    res.status(200).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Открепление компании — admin|superadmin.
adminRouter.post('/admin/companies/detach', requireRole(...ADMIN_LEVEL), async (req, res) => {
  const {chatId, companyId} = req.body || {};
  if (chatId == null || companyId == null) {
    return res.status(400).json({error: 'chatId и companyId обязательны'});
  }
  try {
    const company = await getUserCompanyInfo(Number(companyId)).catch(() => null);
    const result = await detachCompany(chatId, companyId);
    await logEvent(EVENT_TYPES.ADMIN_COMPANY_DETACHED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        targetChatId: chatId,
        companyId: Number(companyId),
        title: company?.title || null,
        slug: company?.slug || null,
      },
    });
    res.status(200).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Заявки на прикрепление компаний — admin|superadmin.
adminRouter.get('/admin/company-attach-requests', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const status = req.query.status || 'pending';
    const requests = await listAttachRequests({status});
    res.status(200).json({requests});
  } catch (err) {
    handleError(res, err);
  }
});

adminRouter.post('/admin/company-attach-requests/:id/approve', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const request = await approveAttachRequest({
      requestId: req.params.id,
      adminChatId: req.currentUser?.chatId ?? null,
    });
    await logEvent(EVENT_TYPES.ADMIN_COMPANY_ATTACHED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        requestId: request.id,
        targetChatId: request.user?.chatId ?? null,
        companyId: request.companyId,
        title: request.companyTitle || null,
        slug: request.companySlug || null,
      },
    });
    res.status(200).json({request});
  } catch (err) {
    handleError(res, err);
  }
});

adminRouter.post('/admin/company-attach-requests/:id/reject', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const request = await rejectAttachRequest({
      requestId: req.params.id,
      adminChatId: req.currentUser?.chatId ?? null,
      rejectReason: req.body?.rejectReason,
    });
    await logEvent(EVENT_TYPES.ADMIN_COMPANY_ATTACH_REJECTED, {
      chatId: req.currentUser?.chatId ?? null,
      payload: {
        requestId: request.id,
        targetChatId: request.user?.chatId ?? null,
        companyId: request.companyId,
        title: request.companyTitle || null,
        slug: request.companySlug || null,
        rejectReason: request.rejectReason || null,
      },
    });
    res.status(200).json({request});
  } catch (err) {
    handleError(res, err);
  }
});

// Заявки на перенос автомобилей — admin|superadmin.
adminRouter.get('/admin/car-transfer-requests', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const status = req.query.status || 'pending';
    const requests = await listCarTransferRequests({status});
    res.status(200).json({requests});
  } catch (err) {
    handleError(res, err);
  }
});

adminRouter.post('/admin/car-transfer-requests/:id/approve', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const request = await approveCarTransferRequest({
      requestId: req.params.id,
      adminChatId: req.currentUser?.chatId ?? null,
    });
    res.status(200).json({request});
  } catch (err) {
    const map = {
      INVALID_REQUEST_ID: [400, 'Некорректный ID заявки'],
      REQUEST_NOT_FOUND: [404, 'Заявка не найдена'],
      REQUEST_ALREADY_RESOLVED: [409, 'Заявка уже обработана'],
      CAR_NOT_FOUND: [404, 'Автомобиль не найден'],
      REQUESTER_NOT_FOUND: [404, 'Пользователь-заявитель не найден'],
    };
    const mapped = map[err?.message];
    if (mapped) return res.status(mapped[0]).json({error: mapped[1]});
    handleError(res, err);
  }
});

adminRouter.post('/admin/car-transfer-requests/:id/reject', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const request = await rejectCarTransferRequest({
      requestId: req.params.id,
      adminChatId: req.currentUser?.chatId ?? null,
      rejectReason: req.body?.rejectReason,
    });
    res.status(200).json({request});
  } catch (err) {
    const map = {
      INVALID_REQUEST_ID: [400, 'Некорректный ID заявки'],
      REQUEST_NOT_FOUND: [404, 'Заявка не найдена'],
      REQUEST_ALREADY_RESOLVED: [409, 'Заявка уже обработана'],
    };
    const mapped = map[err?.message];
    if (mapped) return res.status(mapped[0]).json({error: mapped[1]});
    handleError(res, err);
  }
});

// ================= CMS ADMIN GATEWAY =================
const CONTENT_CMS_COLLECTIONS = new Set([
  'blog_posts',
  'blog_categories',
  'products',
  'hero_slider',
  'media',
]);

const ALLOWED_CMS_COLLECTIONS = new Set([
  ...CONTENT_CMS_COLLECTIONS,
  'partner',
  'partner_category',
  'media_partners',
]);

const CONTENT_CMS_GLOBALS = new Set(['meet']);
const ALLOWED_CMS_GLOBALS = new Set(['meet', 'policy', 'technical_work']);

const canAccessCmsCollection = (roles = [], collection) => {
  if (roles.includes(ROLES.ADMIN) || roles.includes(ROLES.SUPERADMIN)) return true;
  if (roles.includes(ROLES.CONTENT_MANAGER) && CONTENT_CMS_COLLECTIONS.has(collection)) return true;
  return false;
};

const canAccessCmsGlobal = (roles = [], slug) => {
  if (roles.includes(ROLES.ADMIN) || roles.includes(ROLES.SUPERADMIN)) return true;
  if (roles.includes(ROLES.CONTENT_MANAGER) && CONTENT_CMS_GLOBALS.has(slug)) return true;
  return false;
};

const proxyCmsRequest = async (req, res, targetPath, options = {}) => {
  try {
    const role = req.currentUser?.roles?.includes(ROLES.SUPERADMIN)
      ? ROLES.SUPERADMIN
      : ROLES.ADMIN;
    const internalToken = await generateInternalAdminToken(role);

    const headers = {
      Authorization: `Bearer ${internalToken}`,
      ...(options.headers || {}),
    };

    const response = await fetch(`${CMS_API}/api/admin-cms${targetPath}`, {
      method: options.method || req.method,
      headers,
      body: options.body,
    });

    const data = await response.json().catch(() => ({}));
    return res.status(response.status).json(data);
  } catch (err) {
    console.error('CMS admin proxy error:', err);
    return res.status(502).json({error: 'Ошибка связи с CMS'});
  }
};

// Список записей коллекции CMS
adminRouter.get('/admin/cms/collections/:collection', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {collection} = req.params;
  if (!ALLOWED_CMS_COLLECTIONS.has(collection)) {
    return res.status(400).json({error: 'Недопустимая коллекция'});
  }
  if (!canAccessCmsCollection(req.currentUser?.roles, collection)) {
    return res.status(403).json({error: 'Недостаточно прав для этой коллекции'});
  }
  const qs = new URLSearchParams(req.query).toString();
  return proxyCmsRequest(req, res, `/collections/${collection}${qs ? `?${qs}` : ''}`, {method: 'GET'});
});

// Одна запись коллекции CMS (по id или ?by=slug)
adminRouter.get('/admin/cms/collections/:collection/:id', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {collection, id} = req.params;
  if (!ALLOWED_CMS_COLLECTIONS.has(collection)) {
    return res.status(400).json({error: 'Недопустимая коллекция'});
  }
  if (!canAccessCmsCollection(req.currentUser?.roles, collection)) {
    return res.status(403).json({error: 'Недостаточно прав для этой коллекции'});
  }
  const qs = new URLSearchParams(req.query).toString();
  return proxyCmsRequest(req, res, `/collections/${collection}/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`, {method: 'GET'});
});

// Создание записи или загрузка медиа в коллекцию CMS
adminRouter.post('/admin/cms/collections/:collection', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {collection} = req.params;
  if (!ALLOWED_CMS_COLLECTIONS.has(collection)) {
    return res.status(400).json({error: 'Недопустимая коллекция'});
  }
  if (!canAccessCmsCollection(req.currentUser?.roles, collection)) {
    return res.status(403).json({error: 'Недостаточно прав для этой коллекции'});
  }

  if (req.files && req.files.file) {
    const uploaded = Array.isArray(req.files.file) ? req.files.file[0] : req.files.file;
    const formData = new FormData();
    const blob = new Blob([uploaded.data], {type: uploaded.mimetype || 'application/octet-stream'});
    formData.append('file', blob, uploaded.name || `upload-${Date.now()}`);
    if (req.body?.alt) {
      formData.append('alt', String(req.body.alt));
    }
    return proxyCmsRequest(req, res, `/collections/${collection}`, {
      method: 'POST',
      body: formData,
    });
  }

  await proxyCmsRequest(req, res, `/collections/${collection}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(req.body || {}),
  });
  if (res.statusCode < 400) {
    revalidateByCollection(collection).catch(() => {});
  }
});

// Обновление записи коллекции CMS
adminRouter.patch('/admin/cms/collections/:collection/:id', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {collection, id} = req.params;
  if (!ALLOWED_CMS_COLLECTIONS.has(collection)) {
    return res.status(400).json({error: 'Недопустимая коллекция'});
  }
  if (!canAccessCmsCollection(req.currentUser?.roles, collection)) {
    return res.status(403).json({error: 'Недостаточно прав для этой коллекции'});
  }
  await proxyCmsRequest(req, res, `/collections/${collection}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(req.body || {}),
  });
  if (res.statusCode < 400) {
    revalidateByCollection(collection).catch(() => {});
  }
});

// Удаление записи коллекции CMS
adminRouter.delete('/admin/cms/collections/:collection/:id', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {collection, id} = req.params;
  if (!ALLOWED_CMS_COLLECTIONS.has(collection)) {
    return res.status(400).json({error: 'Недопустимая коллекция'});
  }
  if (!canAccessCmsCollection(req.currentUser?.roles, collection)) {
    return res.status(403).json({error: 'Недостаточно прав для этой коллекции'});
  }
  await proxyCmsRequest(req, res, `/collections/${collection}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (res.statusCode < 400) {
    revalidateByCollection(collection).catch(() => {});
  }
});

// Чтение глобала CMS
adminRouter.get('/admin/cms/globals/:slug', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {slug} = req.params;
  if (!ALLOWED_CMS_GLOBALS.has(slug)) {
    return res.status(400).json({error: 'Недопустимый глобал'});
  }
  if (!canAccessCmsGlobal(req.currentUser?.roles, slug)) {
    return res.status(403).json({error: 'Недостаточно прав для этого раздела'});
  }
  return proxyCmsRequest(req, res, `/globals/${slug}`, {method: 'GET'});
});

// Обновление глобала CMS
adminRouter.patch('/admin/cms/globals/:slug', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const {slug} = req.params;
  if (!ALLOWED_CMS_GLOBALS.has(slug)) {
    return res.status(400).json({error: 'Недопустимый глобал'});
  }
  if (!canAccessCmsGlobal(req.currentUser?.roles, slug)) {
    return res.status(403).json({error: 'Недостаточно прав для этого раздела'});
  }
  await proxyCmsRequest(req, res, `/globals/${slug}`, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(req.body || {}),
  });
  if (res.statusCode < 400) {
    revalidateByGlobal(slug).catch(() => {});
  }
});

// Универсальная генерация / улучшение текста для WYSIWYG-редактора в админке
adminRouter.post('/admin/ai/text', requireRole(...CONTENT_LEVEL), aiLimiter, async (req, res) => {
  const startedAt = Date.now();
  const {mode, context, tone, prompt, currentText} = req.body || {};
  const auditBase = {
    endpoint: 'rich_text',
    chatId: req.currentUser?.chatId ?? req.user?.chatId ?? null,
    roles: req.currentUser?.roles || [],
    ip: req.ip,
    mode: mode || 'generate',
    context: context || 'general',
    tone: tone || 'club',
    prompt: String(prompt || ''),
    promptLen: String(prompt || '').trim().length,
    currentTextLen: String(currentText || '').trim().length,
  };

  try {
    const result = await generateRichText({
      mode,
      context,
      tone,
      prompt,
      currentText,
    });
    logAiUsage({
      ...auditBase,
      status: 'ok',
      model: result.model,
      output: result.markdown,
      outputLen: result.markdown.length,
      usage: result.usage,
      durationMs: Date.now() - startedAt,
    }).catch(() => {});
    return res.status(200).json({markdown: result.markdown, model: result.model});
  } catch (err) {
    const code = err?.message || 'UPSTREAM_ERROR';
    logAiUsage({
      ...auditBase,
      status: code === 'AI_OFF_TOPIC' ? 'refused' : 'error',
      errorCode: code,
      durationMs: Date.now() - startedAt,
    }).catch(() => {});

    if (err.message === 'PROMPT_TOO_SHORT') {
      return res.status(400).json({error: 'Опишите задачу или тезисы (минимум 5 символов)'});
    }
    if (err.message === 'TEXT_TOO_SHORT') {
      return res.status(400).json({error: 'В редакторе пока нет текста для улучшения'});
    }
    if (err.message === 'INPUT_TOO_LONG') {
      return res.status(400).json({error: 'Слишком длинный запрос (максимум 4000 символов)'});
    }
    if (err.message === 'TEXT_TOO_LONG') {
      return res.status(400).json({error: 'Слишком большой исходный текст для обработки (максимум 15000 символов)'});
    }
    if (err.message === 'AI_OFF_TOPIC') {
      return res.status(400).json({
        error: 'ИИ-помощник предназначен только для текстов сайта VAGClub21 (генерация кода и сторонних задач отключена)',
      });
    }
    if (err.message === 'AI_NOT_CONFIGURED') {
      return res.status(503).json({error: 'Сервис генерации текста не настроен на сервере'});
    }
    if (err.message === 'AI_EMPTY_RESPONSE') {
      return res.status(502).json({error: 'Модель вернула пустой ответ, попробуйте ещё раз'});
    }
    const upstreamMsg = err?.response?.data?.error?.message || err?.response?.data?.error;
    console.error('admin ai text error:', err?.response?.status || err?.code || err?.message);
    return res.status(502).json({
      error: upstreamMsg || 'Не удалось сгенерировать текст, попробуйте позже',
    });
  }
});

// Генерация черновика статьи блога по тезисам через AgentNexus API
adminRouter.post('/admin/blog/generate', requireRole(...CONTENT_LEVEL), aiLimiter, async (req, res) => {
  const startedAt = Date.now();
  const {brief, categoryTitle, tone, length, existingTitle} = req.body || {};
  const auditBase = {
    endpoint: 'blog_article',
    chatId: req.currentUser?.chatId ?? req.user?.chatId ?? null,
    roles: req.currentUser?.roles || [],
    ip: req.ip,
    mode: 'generate',
    context: 'blog',
    tone: tone || 'club',
    length: length || 'medium',
    categoryTitle: categoryTitle || null,
    prompt: String(brief || ''),
    promptLen: String(brief || '').trim().length,
  };

  try {
    const draft = await generateBlogArticle({
      brief,
      categoryTitle,
      tone,
      length,
      existingTitle,
    });
    logAiUsage({
      ...auditBase,
      status: 'ok',
      model: draft.model,
      output: `${draft.title}\n${draft.contentMarkdown}`,
      outputLen: draft.contentMarkdown.length,
      usage: draft.usage,
      durationMs: Date.now() - startedAt,
    }).catch(() => {});
    const {usage: _usage, ...clientDraft} = draft;
    return res.status(200).json(clientDraft);
  } catch (err) {
    const code = err?.message || 'UPSTREAM_ERROR';
    logAiUsage({
      ...auditBase,
      status: code === 'AI_OFF_TOPIC' ? 'refused' : 'error',
      errorCode: code,
      durationMs: Date.now() - startedAt,
    }).catch(() => {});

    if (err.message === 'BRIEF_TOO_SHORT') {
      return res.status(400).json({error: 'Опишите тезисы подробнее (минимум 10 символов)'});
    }
    if (err.message === 'INPUT_TOO_LONG') {
      return res.status(400).json({error: 'Слишком длинные тезисы (максимум 4000 символов)'});
    }
    if (err.message === 'AI_OFF_TOPIC') {
      return res.status(400).json({
        error: 'ИИ-помощник предназначен только для статей сайта VAGClub21 (генерация кода и сторонних задач отключена)',
      });
    }
    if (err.message === 'AI_NOT_CONFIGURED') {
      return res.status(503).json({error: 'Сервис генерации статей не настроен на сервере'});
    }
    if (
      err.message === 'AI_EMPTY_RESPONSE' ||
      err.message === 'AI_INVALID_JSON' ||
      err.message === 'AI_INCOMPLETE_RESPONSE'
    ) {
      return res.status(502).json({error: 'Модель вернула некорректный формат ответа, попробуйте ещё раз'});
    }
    const upstreamMsg = err?.response?.data?.error?.message || err?.response?.data?.error;
    console.error('admin blog generate error:', err?.response?.status || err?.code || err?.message);
    return res.status(502).json({
      error: upstreamMsg || 'Не удалось сгенерировать статью, попробуйте позже',
    });
  }
});

// Счётчики просмотров статей блога для админки
adminRouter.get('/admin/blog/views', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const views = await getAllBlogViewsMap();
    return res.status(200).json({views});
  } catch (err) {
    handleError(res, err);
  }
});

// Статистика просмотров и переходов всех партнёров (для /admin/partners)
adminRouter.get('/admin/partners/stats', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const days = req.query.days ?? 30;
    const data = await getAllPartnersStatsMap({days});
    return res.status(200).json(data);
  } catch (err) {
    handleError(res, err);
  }
});

// Детальная статистика конкретного партнёра (по slug)
adminRouter.get('/admin/partners/:slug/stats', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const days = req.query.days ?? 30;
    const data = await getPartnerDetailedStats({slug: req.params.slug, days});
    return res.status(200).json(data);
  } catch (err) {
    if (err.message === 'INVALID_SLUG') {
      return res.status(400).json({error: 'Некорректный slug партнёра'});
    }
    handleError(res, err);
  }
});

// Статистика подписчиков на уведомления о встречах
adminRouter.get('/admin/meet/notifications/stats', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const stats = await getMeetNotificationStats();
    return res.status(200).json(stats);
  } catch (err) {
    handleError(res, err);
  }
});

// Рассылка уведомлений о встрече (Web Push, Telegram и/или Email)
adminRouter.post('/admin/meet/notifications/send', requireRole(...CONTENT_LEVEL), async (req, res) => {
  try {
    const {
      title,
      body,
      url = '/meet',
      channels = {webPush: true, telegram: true, email: false},
      testOnly = false,
      adminEndpoint = null,
    } = req.body || {};

    if (!channels?.webPush && !channels?.telegram && !channels?.email) {
      return res.status(400).json({error: 'Выберите хотя бы один канал рассылки'});
    }

    const result = await broadcastMeetNotification({
      title,
      body,
      url,
      channels,
      testOnly: Boolean(testOnly),
      adminChatId: req.currentUser?.chatId ?? null,
      adminEndpoint,
    });

    if (!testOnly) {
      await logEvent(EVENT_TYPES.ADMIN_MEET_NOTIFIED, {
        chatId: req.currentUser?.chatId ?? null,
        payload: {
          title: String(title || '').trim().slice(0, 120),
          url,
          webPush: result.webPush,
          telegram: result.telegram,
          email: result.email,
        },
      });
    }

    return res.status(200).json(result);
  } catch (err) {
    if (err.message === 'INVALID_NOTIFICATION_CONTENT') {
      return res.status(400).json({error: 'Заполните заголовок и текст уведомления'});
    }
    handleError(res, err);
  }
});

// Ручной сброс всего кеша сайта из админки
adminRouter.post('/admin/revalidate', requireRole(...CONTENT_LEVEL), async (req, res) => {
  const results = await revalidateFrontends({all: true});
  const okCount = results.filter((r) => r.ok).length;
  return res.status(200).json({
    ok: okCount > 0,
    message: okCount > 0 ? 'Кеш сайта сброшен' : 'Не удалось достучаться до фронтенда',
    results,
  });
});

export default adminRouter;
