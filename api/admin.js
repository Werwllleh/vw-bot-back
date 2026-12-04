import express from 'express';
import {authenticateAccessToken, generateInternalAdminToken, requireRole} from '../services/auth.js';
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
import {attachCompany, detachCompany} from '../services/companies.js';
import {getPartnersCount} from '../services/cms.js';
import {listEvents} from '../services/events.js';
import {fileProcessing} from '../services/upload.js';
import {addCarImage} from '../services/cars.js';
import {Users, Cars} from '../models.js';
import {CMS_API} from '../utils/consts.js';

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
    const result = await listEvents({cursor: req.query.cursor, limit: req.query.limit});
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
    const [users, cars, partners, cmsRes] = await Promise.all([
      Users.count(),
      Cars.count(),
      getPartnersCount(),
      fetch(`${CMS_API}/api/admin-cms/stats`, {
        headers: { Authorization: `Bearer ${internalToken}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    res.status(200).json({users, cars, partners, cms: cmsRes});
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
    const user = await updateAdminUser(req.params.chatId, req.body || {}, req.currentUser?.chatId);
    res.status(200).json({user});
  } catch (err) {
    handleError(res, err);
  }
});

// Редактирование авто пользователя — admin|superadmin.
adminRouter.patch('/admin/users/:chatId/cars/:carId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const car = await updateUserCarAdmin(req.params.chatId, req.params.carId, req.body || {});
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
    res.status(201).json({images: created});
  } catch (err) {
    handleError(res, err);
  }
});

// Удаление фото авто пользователя — admin|superadmin.
adminRouter.delete('/admin/users/:chatId/cars/:carId/images/:imageId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const result = await deleteUserCarImageAdmin(req.params.chatId, req.params.carId, req.params.imageId);
    res.status(200).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

// Удаление авто пользователя — admin|superadmin.
adminRouter.delete('/admin/users/:chatId/cars/:carId', requireRole(...ADMIN_LEVEL), async (req, res) => {
  try {
    const result = await deleteUserCarAdmin(req.params.chatId, req.params.carId);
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
    const user = await setUserRole(chatId, role);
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
    const result = await detachCompany(chatId, companyId);
    res.status(200).json(result);
  } catch (err) {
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

  return proxyCmsRequest(req, res, `/collections/${collection}`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(req.body || {}),
  });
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
  return proxyCmsRequest(req, res, `/collections/${collection}/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(req.body || {}),
  });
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
  return proxyCmsRequest(req, res, `/collections/${collection}/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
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
  return proxyCmsRequest(req, res, `/globals/${slug}`, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(req.body || {}),
  });
});

export default adminRouter;
