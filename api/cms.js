import express from "express";
import {authenticateAccessToken, generateInternalAdminToken} from "../services/auth.js";
import {validateData} from "./protect.js";
import {UserCompanies, Users} from "../models.js";
import axios from "axios";
import {CMS_API} from "../utils/consts.js";
import {cleanPhone} from "../utils/utils.js";
import {logEvent, EVENT_TYPES, buildChanges} from "../services/events.js";
import {revalidateFrontends} from "../services/revalidate.js";


const cmsRouter = express.Router();

cmsRouter.post(
  '/attach-user-company',
  authenticateAccessToken,
  async (req, res) => {

    try {
      const hashData = await validateData(req, res);

      if (!hashData) {
        if (!res.headersSent) {
          return res.status(401).json({
            message: 'Не удалось проверить пользователя',
          });
        }

        return;
      }

      const chatId = hashData.chatId;

      if (!chatId) {
        return res.status(401).json({
          message: 'Не удалось определить пользователя',
        });
      }

      const user = await Users.findOne({
        where: {
          chatId,
        },
      });

      if (!user) {
        return res.status(404).json({
          message: 'Пользователь не найден',
        });
      }

      const {
        title,
        description,
        categories,
        logo,
        gallery,
        address,
        discount,
        contacts,
        coordinates,
      } = req.body;

      if (!title?.trim()) {
        return res.status(400).json({
          message: 'Название компании обязательно',
        });
      }

      if (!description?.trim()) {
        return res.status(400).json({
          message: 'Описание компании обязательно',
        });
      }

      if (!Array.isArray(categories) || !categories.length) {
        return res.status(400).json({
          message: 'Выберите хотя бы одну категорию',
        });
      }

      const cmsPayload = {
        title: title.trim(),
        on_check: true,
        active: false,
        description: description.trim(),
        categories,

        logo: logo || undefined,

        gallery:
          Array.isArray(gallery) && gallery.length
            ? gallery
            : undefined,

        address: address?.trim() || undefined,
        discount: discount || undefined,

        contacts: {
          instagram:
            contacts?.instagram?.trim() || undefined,

          telegram:
            contacts?.telegram?.trim() || undefined,

          max:
            contacts?.max?.trim() || undefined,

          vk:
            contacts?.vk?.trim() || undefined,

          avito:
            contacts?.avito?.trim() || undefined,

          site:
            contacts?.site?.trim() || undefined,

          yandexMaps:
            contacts?.yandexMaps?.trim() || undefined,

          phones: Array.isArray(contacts?.phones)
            ? contacts.phones
              .filter((item) => item?.phone?.trim())
              .map((item) => ({
                phone: cleanPhone(item.phone.trim()),
              }))
            : [],

          emails: Array.isArray(contacts?.emails)
            ? contacts.emails
              .filter((item) => item?.email?.trim())
              .map((item) => ({
                email: item.email.trim(),
              }))
            : [],
        },

        coordinates: {
          lat: coordinates?.lat ?? undefined,
          lng: coordinates?.lng ?? undefined,
        },
      };

      const internalToken = await generateInternalAdminToken('ADMIN');
      const cmsResponse = await axios.post(
        `${CMS_API}/api/partner`,
        cmsPayload,
        {
          headers: {
            Authorization: `Bearer ${internalToken}`,
          },
        },
      );

      const createdCompany = cmsResponse.data?.doc ?? cmsResponse.data;

      if (!createdCompany?.id) {
        return res.status(502).json({
          message: 'CMS не вернула ID созданной компании',
        });
      }

      const userCompany = await UserCompanies.create({
        userId: user.id,
        companyId: createdCompany.id,
      });

      await logEvent(EVENT_TYPES.PARTNER_CREATED, {
        chatId,
        payload: {
          companyId: createdCompany.id,
          slug: createdCompany.slug || null,
          title: title.trim(),
          discount: cmsPayload.discount ?? null,
          address: cmsPayload.address || null,
          description: description?.trim()?.slice(0, 300) || null,
        },
      });

      revalidateFrontends({tags: ['partners'], paths: ['/partners', '/']}).catch(() => {});

      return res.status(201).json({
        message: 'Компания успешно создана',
        company: createdCompany?.id,
        // userCompany,
      });
    } catch (error) {
      console.error(
        'Ошибка attach-company:',
        error?.response?.data ?? error,
      );

      if (res.headersSent) {
        return;
      }


      return res.status(
        error?.response?.status || 500,
      ).json({
        message: 'Ошибка при прикреплении компании',
      });
    }
  },
);

cmsRouter.patch(
  '/attach-user-company',
  authenticateAccessToken,
  async (req, res) => {
    try {
      const hashData = await validateData(req, res);

      if (!hashData) {
        if (!res.headersSent) {
          return res.status(401).json({
            message: 'Не удалось проверить пользователя',
          });
        }

        return;
      }

      const chatId = hashData.chatId;

      if (!chatId) {
        return res.status(401).json({
          message: 'Не удалось определить пользователя',
        });
      }

      const user = await Users.findOne({
        where: {
          chatId,
        },
      });

      if (!user) {
        return res.status(404).json({
          message: 'Пользователь не найден',
        });
      }

      const {
        id: rawCompanyId,
        data,
      } = req.body ?? {};

      const companyId = Number(rawCompanyId);

      if (
        !Number.isInteger(companyId) ||
        companyId <= 0
      ) {
        return res.status(400).json({
          message: 'Некорректный ID компании',
        });
      }

      if (
        !data ||
        typeof data !== 'object' ||
        Array.isArray(data)
      ) {
        return res.status(400).json({
          message: 'Данные компании не переданы',
        });
      }

      /* Проверяем, что эта компания действительно принадлежит авторизованному пользователю.*/
      const userCompany = await UserCompanies.findOne({
        where: {
          userId: user.id,
          companyId,
        },
      });

      if (!userCompany) {
        return res.status(403).json({
          message:
            'У вас нет прав на обновление этой компании',
        });
      }

      const {
        title,
        description,
        categories,
        logo,
        gallery,
        address,
        discount,
        contacts,
        coordinates,
      } = data;

      if (
        typeof title !== 'string' ||
        !title.trim()
      ) {
        return res.status(400).json({
          message: 'Название компании обязательно',
        });
      }

      if (
        typeof description !== 'string' ||
        !description.trim()
      ) {
        return res.status(400).json({
          message: 'Описание компании обязательно',
        });
      }

      if (
        !Array.isArray(categories) ||
        !categories.length
      ) {
        return res.status(400).json({
          message:
            'Выберите хотя бы одну категорию',
        });
      }

      if (
        gallery !== undefined &&
        gallery !== null &&
        !Array.isArray(gallery)
      ) {
        return res.status(400).json({
          message: 'Галерея должна быть массивом',
        });
      }

      if (
        contacts !== undefined &&
        contacts !== null &&
        (
          typeof contacts !== 'object' ||
          Array.isArray(contacts)
        )
      ) {
        return res.status(400).json({
          message: 'Некорректный формат контактов',
        });
      }

      if (
        coordinates !== undefined &&
        coordinates !== null &&
        (
          typeof coordinates !== 'object' ||
          Array.isArray(coordinates)
        )
      ) {
        return res.status(400).json({
          message: 'Некорректный формат координат',
        });
      }

      const getRelationId = (value) => {
        if (
          value === null ||
          value === undefined ||
          value === ''
        ) {
          return null;
        }

        if (
          typeof value === 'object' &&
          !Array.isArray(value)
        ) {
          return value.id ?? null;
        }

        return value;
      };

      const categoryIds = categories
        .map(getRelationId)
        .filter(
          (id) =>
            id !== null &&
            id !== undefined &&
            id !== '',
        );

      if (!categoryIds.length) {
        return res.status(400).json({
          message:
            'Выберите хотя бы одну категорию',
        });
      }

      const galleryIds = Array.isArray(gallery)
        ? gallery
          .map(getRelationId)
          .filter(
            (id) =>
              id !== null &&
              id !== undefined &&
              id !== '',
          )
        : [];

      const normalizeString = (value) => {
        if (typeof value !== 'string') {
          return null;
        }

        const normalizedValue = value.trim();

        return normalizedValue || null;
      };

      const normalizeCoordinate = (value) => {
        if (
          value === null ||
          value === undefined ||
          value === ''
        ) {
          return null;
        }

        const parsedValue = Number(value);

        return Number.isFinite(parsedValue)
          ? parsedValue
          : Number.NaN;
      };

      const lat = normalizeCoordinate(
        coordinates?.lat,
      );

      const lng = normalizeCoordinate(
        coordinates?.lng,
      );

      if (
        Number.isNaN(lat) ||
        (
          lat !== null &&
          (lat < -90 || lat > 90)
        )
      ) {
        return res.status(400).json({
          message:
            'Широта должна быть числом от -90 до 90',
        });
      }

      if (
        Number.isNaN(lng) ||
        (
          lng !== null &&
          (lng < -180 || lng > 180)
        )
      ) {
        return res.status(400).json({
          message:
            'Долгота должна быть числом от -180 до 180',
        });
      }

      const normalizedPhones = Array.isArray(
        contacts?.phones,
      )
        ? contacts.phones
          .filter((item) =>
            item?.phone?.trim(),
          )
          .map((item) => ({
            /*
             * Если ID строки пришёл с frontend,
             * сохраняем его.
             */
            ...(
              item.id !== undefined &&
              item.id !== null &&
              item.id !== ''
                ? {
                  id: item.id,
                }
                : {}
            ),

            phone: cleanPhone(item.phone.trim()),
          }))
        : [];

      const normalizedEmails = Array.isArray(
        contacts?.emails,
      )
        ? contacts.emails
          .filter((item) =>
            item?.email?.trim(),
          )
          .map((item) => ({
            ...(
              item.id !== undefined &&
              item.id !== null &&
              item.id !== ''
                ? {
                  id: item.id,
                }
                : {}
            ),

            email: item.email.trim(),
          }))
        : [];

      // Получаем текущее состояние компании в CMS до PATCH, чтобы сохранить статус публикации и зафиксировать diff
      let prevCompany = null;
      try {
        const prevRes = await axios.get(`${CMS_API}/api/partner/${encodeURIComponent(String(companyId))}`);
        prevCompany = prevRes.data?.doc ?? prevRes.data ?? null;
      } catch {
        // Не блокируем обновление компании, если чтение предыдущего состояния не удалось
      }

      if (prevCompany?.blacklist) {
        return res.status(403).json({
          message: 'Компания заблокирована, редактирование недоступно',
        });
      }

      // Опубликованная компания остаётся active: true; неопубликованная — остаётся на проверке
      const keepActive = Boolean(prevCompany?.active);

      const cmsPayload = {
        title: title.trim(),
        on_check: !keepActive,
        active: keepActive,
        description: description.trim(),

        categories: categoryIds,

        /*
         * null удалит логотип у компании.
         */
        logo: getRelationId(logo),

        /*
         * Пустой массив полностью очистит галерею.
         */
        gallery: galleryIds,

        /*
         * null очистит значение в Payload.
         */
        address: normalizeString(address),

        discount:
          discount === undefined ||
          discount === null ||
          discount === ''
            ? null
            : discount,

        contacts: {
          instagram: normalizeString(
            contacts?.instagram,
          ),

          telegram: normalizeString(
            contacts?.telegram,
          ),

          max: normalizeString(
            contacts?.max,
          ),

          vk: normalizeString(
            contacts?.vk,
          ),

          avito: normalizeString(
            contacts?.avito,
          ),

          site: normalizeString(
            contacts?.site,
          ),

          yandexMaps: normalizeString(
            contacts?.yandexMaps,
          ),

          phones: normalizedPhones,

          emails: normalizedEmails,
        },

        coordinates: {
          lat,
          lng,
        },
      };

      /*
       * Важно:
       *
       * Для обновления конкретной компании
       * ID должен быть в URL:
       *
       * PATCH /api/partner/15
       */
      const internalToken = await generateInternalAdminToken('ADMIN');
      const cmsResponse = await axios.patch(
        `${CMS_API}/api/partner/${encodeURIComponent(
          String(companyId),
        )}`,
        cmsPayload,
        {
          headers: {
            Authorization: `Bearer ${internalToken}`,
          },
        },
      );

      const updatedCompany =
        cmsResponse.data?.doc ??
        cmsResponse.data;

      if (!updatedCompany?.id) {
        return res.status(502).json({
          message:
            'CMS не вернула обновлённую компанию',
        });
      }

      const extractPhones = (obj) =>
        (Array.isArray(obj?.contacts?.phones) ? obj.contacts.phones : [])
          .map((item) => item?.phone)
          .filter(Boolean);
      const extractEmails = (obj) =>
        (Array.isArray(obj?.contacts?.emails) ? obj.contacts.emails : [])
          .map((item) => item?.email)
          .filter(Boolean);
      const extractMediaId = (val) => {
        if (!val) return null;
        return typeof val === 'object' ? (val.id ?? null) : val;
      };
      const extractGalleryIds = (obj) =>
        (Array.isArray(obj?.gallery) ? obj.gallery : [])
          .map((item) => (typeof item === 'object' ? (item?.image?.id ?? item?.id ?? null) : item))
          .filter((v) => v != null);

      const companyChanges = prevCompany
        ? buildChanges(prevCompany, cmsPayload, [
            {key: 'title', label: 'Название'},
            {key: 'description', label: 'Описание'},
            {key: 'discount', label: 'Скидка (%)', format: (v) => (v != null && v !== '' ? `${v}%` : null)},
            {key: 'address', label: 'Адрес'},
            {key: 'instagram', label: 'Instagram', get: (o) => o?.contacts?.instagram},
            {key: 'telegram', label: 'Telegram', get: (o) => o?.contacts?.telegram},
            {key: 'vk', label: 'VK', get: (o) => o?.contacts?.vk},
            {key: 'max', label: 'MAX', get: (o) => o?.contacts?.max},
            {key: 'avito', label: 'Avito', get: (o) => o?.contacts?.avito},
            {key: 'site', label: 'Сайт', get: (o) => o?.contacts?.site},
            {key: 'yandexMaps', label: 'Яндекс.Карты', get: (o) => o?.contacts?.yandexMaps},
            {key: 'phones', label: 'Телефоны', get: extractPhones},
            {key: 'emails', label: 'Email', get: extractEmails},
            {
              key: 'logo',
              label: 'Логотип',
              get: (o) => extractMediaId(o?.logo),
              format: (v) => (v != null ? `ID ${v}` : 'Нет'),
            },
            {
              key: 'gallery',
              label: 'Галерея',
              get: (o) => extractGalleryIds(o).join(','),
              format: (v) => {
                const count = v ? String(v).split(',').filter(Boolean).length : 0;
                return count ? `Фото: ${count} шт.` : 'Пусто';
              },
            },
          ])
        : [];

      /*
       * UserCompanies.create здесь не нужен.
       *
       * Связь пользователя с компанией уже существует.
       */
      await logEvent(EVENT_TYPES.COMPANY_UPDATED, {
        chatId,
        payload: {
          companyId,
          slug: updatedCompany.slug || prevCompany?.slug || null,
          title: title.trim(),
          discount: cmsPayload.discount ?? null,
          address: cmsPayload.address || null,
          changes: companyChanges,
        },
      });

      // Удаляем из CMS только те медиа, которые реально принадлежали этой компании и были убраны пользователем
      if (prevCompany) {
        const prevMediaIds = new Set();
        const prevLogoId = extractMediaId(prevCompany.logo);
        if (prevLogoId != null) prevMediaIds.add(String(prevLogoId));
        for (const gid of extractGalleryIds(prevCompany)) {
          prevMediaIds.add(String(gid));
        }

        const nextMediaIds = new Set();
        if (cmsPayload.logo != null) nextMediaIds.add(String(cmsPayload.logo));
        for (const gid of galleryIds) {
          nextMediaIds.add(String(gid));
        }

        const removedIds = [...prevMediaIds].filter((id) => !nextMediaIds.has(id));
        if (removedIds.length) {
          await Promise.allSettled(
            removedIds.map((mediaId) =>
              axios.delete(`${CMS_API}/api/media_partners/remove/${encodeURIComponent(mediaId)}`, {
                headers: { Authorization: `Bearer ${internalToken}` },
              })
            )
          );
        }
      }

      revalidateFrontends({tags: ['partners'], paths: ['/partners', '/']}).catch(() => {});

      return res.status(200).json({
        message: 'Компания успешно обновлена',
        company: updatedCompany,
      });
    } catch (error) {
      console.error(
        'Ошибка обновления компании:',
        error?.response?.data ?? error,
      );

      if (res.headersSent) {
        return;
      }

      const cmsStatus =
        error?.response?.status;

      const status =
        Number.isInteger(cmsStatus) &&
        cmsStatus >= 400 &&
        cmsStatus <= 599
          ? cmsStatus
          : 500;

      const cmsMessage =
        error?.response?.data?.errors?.[0]
          ?.message ??
        error?.response?.data?.message;

      return res.status(status).json({
        message:
          cmsMessage ||
          'Ошибка при обновлении компании',
      });
    }
  },
);

export default cmsRouter;
