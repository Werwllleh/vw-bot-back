import express from "express";
import {authenticateAccessToken} from "../services/auth.js";
import {validateData} from "./protect.js";
import {translite} from "../functions/translite.js";
import {Partners, Users, UserCompanies} from "../models.js";
import {randomColor} from "../functions/randomColor.js";
import {
  isCompanyClaimed,
  getMyAttachRequest,
  createAttachRequest,
} from "../services/companies.js";
import {getUserCompanyInfo} from "../services/cms.js";
import {getUserWithRoles} from "../services/roles.js";
import {
  recordPartnerClick,
  recordPartnerView,
  getPartnerDetailedStats,
} from "../services/partner-stats.js";
import {createCaptchaChallenge, verifyCaptchaChallenge} from "../services/captcha.js";
import {logEvent, EVENT_TYPES} from "../services/events.js";

const router = express.Router();

// Публичная проверка: занята ли компания (прикреплена ли к какому-либо пользователю).
// Нужна фронту, чтобы скрывать блок «оставить заявку на прикрепление».
router.get('/company/:id/attached', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({error: 'Некорректный id компании'});
  }
  try {
    const attached = await isCompanyClaimed(id);
    return res.status(200).json({attached});
  } catch (error) {
    console.error('Ошибка проверки прикрепления компании', error);
    return res.status(500).json({error: 'internal error'});
  }
});

// Капча для заявки на прикрепление компании
router.get('/company/attach-captcha', authenticateAccessToken, async (req, res) => {
  try {
    const challenge = await createCaptchaChallenge('company_attach');
    return res.status(200).json(challenge);
  } catch (error) {
    console.error('Ошибка генерации капчи', error);
    return res.status(500).json({error: 'Не удалось сгенерировать капчу'});
  }
});

// Статус собственной заявки пользователя на прикрепление компании
router.get('/company/:id/my-attach-request', authenticateAccessToken, async (req, res) => {
  const hashData = await validateData(req, res);
  if (!hashData) return;
  try {
    const request = await getMyAttachRequest(hashData.chatId, req.params.id);
    return res.status(200).json({request});
  } catch (error) {
    if (error.message === 'INVALID_COMPANY_ID') {
      return res.status(400).json({error: 'Некорректный id компании'});
    }
    if (error.message === 'USER_NOT_FOUND') {
      return res.status(404).json({error: 'Пользователь не найден'});
    }
    console.error('Ошибка получения статуса заявки на компанию', error);
    return res.status(500).json({error: 'internal error'});
  }
});

// Подача заявки на прикрепление компании (с проверкой капчи)
router.post('/company/:id/attach-request', authenticateAccessToken, async (req, res) => {
  const hashData = await validateData(req, res);
  if (!hashData) return;

  const {phone, comment, captchaToken, captchaAnswer} = req.body || {};
  const captchaCheck = await verifyCaptchaChallenge(captchaToken, captchaAnswer, 'company_attach');
  if (!captchaCheck.ok) {
    const msgMap = {
      CAPTCHA_REQUIRED: 'Введите символы с картинки',
      CAPTCHA_EXPIRED: 'Срок действия капчи истёк, обновите её и попробуйте снова',
      CAPTCHA_INVALID: 'Некорректная капча, обновите её',
      CAPTCHA_WRONG: 'Неверный код с картинки',
    };
    return res.status(400).json({
      error: msgMap[captchaCheck.error] || 'Ошибка проверки капчи',
      code: captchaCheck.error,
    });
  }

  try {
    const request = await createAttachRequest({
      chatId: hashData.chatId,
      companyId: req.params.id,
      phone,
      comment,
    });
    await logEvent(EVENT_TYPES.COMPANY_ATTACH_REQUESTED, {
      chatId: hashData.chatId,
      payload: {
        requestId: request.id,
        companyId: request.companyId,
        title: request.companyTitle,
        slug: request.companySlug,
      },
    });
    return res.status(201).json({request});
  } catch (error) {
    const map = {
      INVALID_COMPANY_ID: [400, 'Некорректный id компании'],
      INVALID_PHONE: [400, 'Укажите корректный номер телефона'],
      USER_NOT_FOUND: [404, 'Пользователь не найден'],
      COMPANY_NOT_FOUND: [404, 'Компания не найдена'],
      COMPANY_ALREADY_CLAIMED: [409, 'Компания уже прикреплена к другому пользователю'],
      REQUEST_ALREADY_PENDING: [409, 'Вы уже отправили заявку на эту компанию, она ожидает проверки'],
    };
    const mapped = map[error.message];
    if (mapped) return res.status(mapped[0]).json({error: mapped[1]});
    console.error('Ошибка создания заявки на прикрепление компании', error);
    return res.status(500).json({error: 'internal error'});
  }
});

//добавление партнера
router.post('/partners', authenticateAccessToken, async (req, res) => {
  const hashData = await validateData(req, res);

  const partnerData = req.body;
  const chatId = hashData?.chatId;

  if (!chatId) {
    return res.status(403).json({
      message: 'Неавторизованный пользователь',
    });
  }

  if (!partnerData?.title?.trim()) {
    return res.status(400).json({
      message: 'Название компании обязательно',
    });
  }

  const payload = {
    title: partnerData.title.trim(),
    slug: translite(partnerData.title.trim()),
    description: partnerData?.description?.trim() || "",
    phones: partnerData.phones,
    site: partnerData?.site?.trim() || "",
    instagram: partnerData?.instagram?.trim() || "",
    telegram: partnerData?.telegram?.trim() || "",
    whatsapp: partnerData?.whatsapp?.trim() || "",
    max: partnerData?.max?.trim() || "",
    vk: partnerData?.vk?.trim() || "",
    yandex_profile: partnerData?.yandex_profile?.trim() || "",
    address: partnerData?.address?.trim() || "",
    coordinates: partnerData?.coordinates?.trim() || "",
    chatId: chatId
  }

  try {
    await Partners.create(payload);
    return res.status(200).json();
  } catch (error) {
    console.error('Ошибка при создании партнера', error);
    return res.status(500).json({
      message: 'Ошибка при создании партнера',
    });
  }
});


// Публичный трекинг просмотров и переходов со страницы партнёра
router.post(
  '/partners/track',
  express.text({type: 'text/plain', limit: '4kb'}),
  async (req, res) => {
    try {
      let body = req.body;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          body = {};
        }
      }
      const {slug, type, target} = body || {};
      const ip = req.ip || req.headers['x-forwarded-for'] || '';
      const userAgent = req.headers['user-agent'] || '';

      if (type === 'view') {
        const result = await recordPartnerView({slug, ip, userAgent});
        return res.status(200).json(result);
      }
      if (type === 'click') {
        const result = await recordPartnerClick({slug, target, ip, userAgent});
        return res.status(200).json(result);
      }
      return res.status(400).json({error: 'Некорректный тип события'});
    } catch (error) {
      console.error('Ошибка трекинга партнёра:', error);
      return res.status(500).json({error: 'internal error'});
    }
  },
);

// Статистика партнёра для владельца привязанной компании (или админа/контент-менеджера)
router.get('/company/:id/stats', authenticateAccessToken, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({error: 'Некорректный id компании'});
  }
  const chatId = req.user?.chatId;
  if (!chatId) {
    return res.status(401).json({error: 'Не авторизован'});
  }

  try {
    const user = await Users.findOne({where: {chatId}});
    if (!user) {
      return res.status(404).json({error: 'Пользователь не найден'});
    }

    const owned = await UserCompanies.findOne({where: {userId: user.id, companyId: id}});
    if (!owned) {
      const withRoles = await getUserWithRoles(chatId);
      const isPrivileged = withRoles?.roles?.some((r) =>
        ['SUPERADMIN', 'ADMIN', 'CONTENT_MANAGER'].includes(r),
      );
      if (!isPrivileged) {
        return res.status(403).json({error: 'Нет доступа к статистике этой компании'});
      }
    }

    const company = await getUserCompanyInfo(id);
    if (!company?.slug) {
      return res.status(404).json({error: 'Компания не найдена'});
    }

    const days = req.query.days ?? 30;
    const stats = await getPartnerDetailedStats({slug: company.slug, days});
    return res.status(200).json({
      companyId: id,
      title: company.title || '',
      ...stats,
    });
  } catch (error) {
    console.error('Ошибка получения статистики компании:', error);
    return res.status(500).json({error: 'Не удалось загрузить статистику'});
  }
});

export default router;
