import express from "express";
import {AUTOMOBILES, BRANDS, MODELS} from "../utils/consts.js";
import logger from "../functions/logger.js";
import {v4 as uuidv4} from "uuid";
import fs from "fs";
import path from "path";
import {getUsersCars} from "../db/cars-methods.js";
import {authenticateAccessToken} from "../services/auth.js";
import {validateData} from "./protect.js";
import {addUserCar, getUserCar, otherCars, updateUserCar} from "../services/cars.js";
import {createCarTransferRequest} from "../services/car-transfer-requests.js";
import {Cars, CarsImages} from "../models.js";
import {logEvent, EVENT_TYPES, buildChanges, buildCarSlug} from "../services/events.js";

const adminId = process.env.ADMIN;

const router = express.Router();

router.post("/add-car", authenticateAccessToken, async (req, res) => {
  try {

    const hashData = await validateData(req, res);
    const chatId = hashData.chatId;

    const carInfo = req.body;

    if (!chatId || !carInfo || !Object.values(carInfo).length) {
      return res.status(400).json({ message: "Некорректные данные" });
    }

    try {
      const checkCarData = await getUserCar(carInfo.number);

      if (!checkCarData) {
        const data = await addUserCar(chatId, carInfo);
        await logEvent(EVENT_TYPES.CAR_ADDED, {
          chatId,
          payload: {
            carId: data.id,
            slug: buildCarSlug(data),
            brand: data.brand || carInfo.brand,
            model: data.model || carInfo.model,
            year: data.year || carInfo.year || null,
            number: data.number || carInfo.number || null,
            note: data.note || carInfo.note || null,
            drive2: data.drive2 || carInfo.drive2 || null,
          },
        });
        return res.status(200).json({
          carId: data.id
        });
      } else {
        const isOwner = String(checkCarData.chatId) === String(chatId);
        if (isOwner) {
          return res.status(409).json({
            carId: checkCarData.id,
            isOwner: true,
            message: "Этот автомобиль уже в вашем гараже — можно добавить фото",
          });
        }
        const ownerHasTelegram = Number(checkCarData.chatId) > 0;
        return res.status(409).json({
          isOwner: false,
          canRequestTransfer: true,
          ownerHasTelegram,
          message: ownerHasTelegram
            ? "Автомобиль с таким номером уже привязан к аккаунту через Telegram. Возможно, это ваш прошлый профиль — попробуйте войти через Telegram или подайте заявку на перенос."
            : "Автомобиль с таким номером уже зарегистрирован в другом профиле. Если это ваша машина — подайте заявку на перенос администратору.",
        });
      }
    } catch (error) {
      /*if (error?.name === "SequelizeUniqueConstraintError" || error?.original?.code === "23505") {
        return res.status(409).json({
          message: "Данный номер авто уже зарегистрирован, добавьте фото",
        });
      }*/

      console.error("Ошибка при добавлении авто:", error);
      return res.status(500).json({
        message: "Произошла ошибка, попробуйте позже",
      });
    }
  } catch (e) {
    console.error("Ошибка в add-car маршруте:", e);
    return res.status(500).json({ message: "Ошибка сервера" });
  }
});

router.post("/update-car", authenticateAccessToken, async (req, res) => {
  try {

    const hashData = await validateData(req, res);
    const chatId = hashData.chatId;

    const carId = req.body.carId;
    const newCarInfo = req.body.data;

    if (!chatId || !carId || !newCarInfo || !Object.values(newCarInfo).length) {
      return res.status(400).json({ message: "Некорректные данные" });
    }

    try {
      const checkCarData = await getUserCar(null, carId);

      if (!checkCarData) {
        return res.status(404).json({
          message: "Авто не найдено",
        });
      }

      if (String(chatId) !== String(checkCarData.chatId) && String(process.env.ADMIN) !== String(chatId)) {
        return res.status(403).json({
          message: "Нет доступа",
        });
      }

      const beforeCar = {
        brand: checkCarData.brand,
        model: checkCarData.model,
        year: checkCarData.year,
        number: checkCarData.number,
        note: checkCarData.note,
        drive2: checkCarData.drive2,
      };
      const update = await updateUserCar(carId, newCarInfo);

      if (update) {
        const afterCar = {
          brand: newCarInfo.brand ?? beforeCar.brand,
          model: newCarInfo.model ?? beforeCar.model,
          year: newCarInfo.year !== undefined ? newCarInfo.year : beforeCar.year,
          number: newCarInfo.number !== undefined ? newCarInfo.number : beforeCar.number,
          note: newCarInfo.note !== undefined ? newCarInfo.note : beforeCar.note,
          drive2: newCarInfo.drive2 !== undefined ? newCarInfo.drive2 : beforeCar.drive2,
        };
        const changes = buildChanges(beforeCar, afterCar, [
          {key: 'brand', label: 'Марка'},
          {key: 'model', label: 'Модель'},
          {key: 'year', label: 'Год выпуска'},
          {key: 'number', label: 'Госномер'},
          {key: 'note', label: 'Описание'},
          {key: 'drive2', label: 'Drive2'},
        ]);
        await logEvent(EVENT_TYPES.CAR_UPDATED, {
          chatId,
          payload: {
            carId: checkCarData.id,
            slug: buildCarSlug({id: checkCarData.id, brand: afterCar.brand, model: afterCar.model}),
            brand: afterCar.brand,
            model: afterCar.model,
            year: afterCar.year || null,
            number: afterCar.number || null,
            changes,
          },
        });
        return res.status(200).json({
          message: "Данные обновлены",
        });
      } else {
        return res.status(500).json({
          message: "Что-то пошло не так",
        });
      }

    } catch (error) {
      console.error("Ошибка при обновлении авто:", error);
      return res.status(500).json({
        message: "Произошла ошибка, попробуйте позже",
      });
    }
  } catch (e) {
    console.error("Ошибка в update-car маршруте:", e);
    return res.status(500).json({ message: "Ошибка сервера" });
  }
});

router.post("/delete-car", authenticateAccessToken, async (req, res) => {
  try {
    const hashData = await validateData(req, res);
    const chatId = hashData.chatId;

    const carId = req.body.carId;

    if (!chatId || !carId) {
      return res.status(400).json({ message: "Некорректные данные" });
    }

    try {
      const carData = await getUserCar(null, carId);

      if (!carData) {
        return res.status(404).json({
          message: "Авто не найдено",
        });
      }

      if (String(chatId) !== String(carData.chatId) && String(process.env.ADMIN) !== String(chatId)) {
        return res.status(403).json({
          message: "Нет доступа",
        });
      }

      if (carData.carsImages.length) {
        for (const img of carData.carsImages) {
          const imgPath = path.join(process.env.IMAGES_DIR, img.source);

          if (fs.existsSync(imgPath)) {
            try {
              fs.unlinkSync(imgPath);
            } catch (err) {
              console.error("Ошибка удаления файла:", err);
            }
          }
        }
      }

      await CarsImages.destroy({
        where: { carId: carData.id }
      });

      await Cars.destroy({
        where: { id: carData.id }
      });

      await logEvent(EVENT_TYPES.CAR_DELETED, {
        chatId,
        payload: {
          carId: carData.id,
          brand: carData.brand,
          model: carData.model,
          year: carData.year || null,
          number: carData.number || null,
          note: carData.note || null,
          photosCount: Array.isArray(carData.carsImages) ? carData.carsImages.length : 0,
        },
      });

      return res.status(200).json({
        message: "Автомобиль удалён",
        carId: carData.id
      });

    } catch (error) {
      console.error("Ошибка при удалении авто:", error);
      return res.status(500).json({
        message: "Произошла ошибка, попробуйте позже",
      });
    }

  } catch (e) {
    console.error("Ошибка в delete-car маршруте:", e);
    return res.status(500).json({ message: "Ошибка сервера" });
  }
});

router.post("/car-info", async (req, res) => {
  try {

    const {carId, carNumber} = req.body;

    if (!carId && !carNumber) {
      return res.status(400).json({ message: "Данные для поиска не переданы" });
    }

    try {
      const carData = await getUserCar(carNumber, carId);

      if (!carData) {
        return res.status(404).json({
          message: "Авто не найдено",
        });
      }

      const publicCar = typeof carData.toJSON === "function" ? carData.toJSON() : { ...carData };
      delete publicCar.chatId;

      return res.status(200).json(publicCar);

    } catch (error) {
      console.error("Ошибка при поиске авто:", error);
      return res.status(500).json({
        message: "Произошла ошибка, попробуйте позже",
      });
    }

  } catch (e) {
    console.error("Ошибка в car-info маршруте:", e);
    return res.status(500).json({ message: "Ошибка сервера" });
  }
})

router.post("/car-photo-event", authenticateAccessToken, async (req, res) => {
  try {
    const chatId = req.user?.chatId;
    if (!chatId) {
      return res.status(401).json({ message: "Не авторизован" });
    }

    const {
      event,
      carId,
      reason,
      stage,
      fileName,
      fileType,
      fileSize,
      status,
      error,
    } = req.body || {};

    if (event !== "skipped" && event !== "upload_error") {
      return res.status(400).json({ message: "Неизвестный тип события" });
    }

    let carPayload = {};
    const parsedCarId = carId != null ? Number(carId) : null;
    if (parsedCarId && Number.isInteger(parsedCarId)) {
      const car = await Cars.findOne({
        where: { id: parsedCarId, chatId: String(chatId) },
        attributes: ["id", "brand", "model", "year", "number"],
      });
      if (car) {
        carPayload = {
          carId: car.id,
          brand: car.brand,
          model: car.model,
          year: car.year,
          number: car.number,
          slug: buildCarSlug(car),
        };
      } else {
        carPayload = { carId: parsedCarId };
      }
    }

    const ua = String(req.headers["user-agent"] || "").slice(0, 220) || null;
    const eventType =
      event === "skipped"
        ? EVENT_TYPES.CAR_PHOTO_SKIPPED
        : EVENT_TYPES.CAR_PHOTO_UPLOAD_ERROR;

    const payload = {
      ...carPayload,
      ...(reason ? { reason: String(reason).slice(0, 80) } : {}),
      ...(stage ? { stage: String(stage).slice(0, 40) } : {}),
      ...(fileName ? { fileName: String(fileName).slice(0, 140) } : {}),
      ...(fileType ? { fileType: String(fileType).slice(0, 80) } : {}),
      ...(typeof fileSize === "number" && Number.isFinite(fileSize) ? { fileSize } : {}),
      ...(status != null ? { status: Number(status) || String(status).slice(0, 20) } : {}),
      ...(error ? { error: String(error).slice(0, 300) } : {}),
      ...(ua ? { userAgent: ua } : {}),
    };

    await logEvent(eventType, { chatId, payload });
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error("Ошибка в car-photo-event:", e);
    return res.status(500).json({ message: "Ошибка сервера" });
  }
});

router.post("/other-cars", async (req, res) => {
  try {

    const {count} = req.body;

    try {
      const otherCarsData = await otherCars(count);

      if (!otherCarsData) {
        return res.status(404).json({
          message: "Авто не найдено",
        });
      }

      return res.status(200).json(otherCarsData);

    } catch (error) {
      console.error("Ошибка при поиске автомобилей:", error);
      return res.status(500).json({
        message: "Произошла ошибка, попробуйте позже",
      });
    }

  } catch (e) {
    console.error("Ошибка в other-cars маршруте:", e);
    return res.status(500).json({ message: "Ошибка сервера" });
  }
})


router.get("/register-cars", async (req, res) => {
  try {
    return res.json({
      brands: BRANDS,
      models: MODELS
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({message: 'Ошибка сервера'});
  }
});


//site
router.get('/cars', async (req, res) => {
  try {
    const { number, page = 1, limit = 20 } = req.query;

    const result = await getUsersCars({
      number,
      page: Number(page),
      limit: Number(limit),
    });

    return res.status(200).json(result);
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: 'Ошибка сервера' });
  }
});

// Подача заявки на перенос уже зарегистрированного автомобиля в текущий профиль
router.post('/cars/transfer-request', authenticateAccessToken, async (req, res) => {
  try {
    const hashData = await validateData(req, res);
    if (!hashData?.chatId) return;

    const { number, comment } = req.body || {};
    if (!number || typeof number !== 'string') {
      return res.status(400).json({ error: 'Укажите госномер автомобиля' });
    }

    const request = await createCarTransferRequest({
      requesterChatId: hashData.chatId,
      carNumber: number,
      comment,
    });

    return res.status(201).json({
      request: {
        id: request.id,
        carNumber: request.carNumber,
        carTitle: request.carTitle,
        status: request.status,
        ownerNotified: request.ownerNotified,
        createdAt: request.createdAt,
      },
      message: 'Заявка на перенос отправлена администратору',
    });
  } catch (err) {
    const map = {
      COMMENT_TOO_SHORT: [400, 'Опишите ситуацию подробнее (минимум 15 символов)'],
      COMMENT_TOO_LONG: [400, 'Комментарий слишком длинный (максимум 1000 символов)'],
      USER_NOT_FOUND: [404, 'Пользователь не найден'],
      USER_BANNED: [403, 'Ваш аккаунт заблокирован'],
      CAR_NOT_FOUND: [404, 'Автомобиль с таким номером не найден'],
      ALREADY_OWNER: [409, 'Этот автомобиль уже находится в вашем гараже'],
      REQUEST_ALREADY_PENDING: [409, 'Вы уже отправили заявку на этот автомобиль — она ожидает проверки администратором'],
      DAILY_LIMIT_EXCEEDED: [429, 'Превышен дневной лимит заявок на перенос (не более 3 в сутки)'],
    };
    const mapped = map[err?.message];
    if (mapped) return res.status(mapped[0]).json({ error: mapped[1] });
    console.error('Ошибка создания заявки на перенос авто:', err);
    return res.status(500).json({ error: 'Не удалось отправить заявку, попробуйте позже' });
  }
});

export default router;
