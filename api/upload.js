import express from "express";
import path from "path";
import fs from "fs";
import {Cars, CarsImages, Users} from "../models.js";
import sequelize from "../db.js";
import logger from "../functions/logger.js";
import {deleteFile, fileProcessing, removeFile} from "../services/upload.js";
import {authenticateAccessToken} from "../services/auth.js";
import {validateData} from "./protect.js";
import {addCarImage} from "../services/cars.js";
import {logEvent, EVENT_TYPES, buildCarSlug} from "../services/events.js";
import {revalidateFrontends} from "../services/revalidate.js";
import {uploadLimiter} from "../functions/rateLimit.js";

const MAX_CAR_IMAGES = 6;
const router = express.Router();

router.post("/upload", uploadLimiter, authenticateAccessToken, async (req, res) => {
  try {

    const uploadDir = path.resolve(process.env.UPLOAD_DIR);

    // Если директории не существует, создаем её
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, {recursive: true});
    }

    const hashData = await validateData(req, res);
    if (!hashData && !req.user?.chatId) return;
    const chatId = hashData?.chatId || req.user?.chatId;
    const uploadCategory = req.body.type;

    const carId = req.body.carId;

    if (!req.files || !Object.keys(req.files).length) {
      return res.status(400).json({ message: "Файлы не переданы" });
    }

    const files = Object.values(req.files)[0];
    // Обработка: если массив — несколько файлов, если нет — один
    const filesArray = Array.isArray(files) ? files : [files];

    // Проверяем существование сущностей, права и лимит ДО сохранения файлов на диск
    let targetUser = null;
    let targetCar = null;

    if (uploadCategory === 'avatar') {
      targetUser = await Users.findOne({ where: { chatId } });
      if (!targetUser) {
        return res.status(404).json({ message: "Пользователь не найден" });
      }
    } else if (uploadCategory === 'car') {
      if (!carId) {
        return res.status(400).json({ message: "Не указан ID автомобиля" });
      }
      targetCar = await Cars.findOne({ where: { id: carId } });
      if (!targetCar) {
        return res.status(404).json({ message: "Автомобиль не найден" });
      }
      const isOwner = String(targetCar.chatId) === String(chatId);
      const isAdmin =
        String(process.env.ADMIN) === String(chatId) ||
        (Array.isArray(req.user?.roles) && req.user.roles.some((r) => r === 'ADMIN' || r === 'SUPERADMIN'));

      if (!isOwner && !isAdmin) {
        return res.status(403).json({ message: "Нет прав на добавление фото к этому автомобилю" });
      }

      const existingCount = await CarsImages.count({ where: { carId: targetCar.id } });
      if (existingCount + filesArray.length > MAX_CAR_IMAGES) {
        return res.status(400).json({
          message: `Максимум ${MAX_CAR_IMAGES} фотографий для одного автомобиля`,
        });
      }
    }

    const results = await Promise.all(
      filesArray.map(async (file) => {
        const { path, filename } = await fileProcessing(file);
        return { filename, path };
      })
    );

    if (uploadCategory === 'avatar' && targetUser) {
      const uploaded = results.find((r) => r?.filename);
      if (!uploaded?.filename) {
        return res.status(400).json({ message: "Не удалось обработать аватар" });
      }
      if (targetUser.avatarSource === 'custom' && targetUser.avatar) {
        removeFile(targetUser.avatar, process.env.IMAGES_DIR);
      }
      await targetUser.update({
        avatar: uploaded.filename,
        avatarSource: 'custom',
      });
      await logEvent(EVENT_TYPES.USER_UPDATED, {
        chatId,
        payload: { name: targetUser.name || null, action: 'avatar_updated' },
      });
      return res.status(200).json({
        message: "Аватар обновлён",
        avatar: uploaded.filename,
        files: results,
      });
    }

    if (uploadCategory === 'car' && targetCar) {
      const focal = {
        focalX: req.body?.focalX,
        focalY: req.body?.focalY,
      };

      const uploadedCarImgs = results.filter(carImg => carImg?.filename);
      await Promise.all(
        uploadedCarImgs.map(carImg => addCarImage(targetCar.id, carImg.filename, focal))
      );

      if (uploadedCarImgs.length) {
        await logEvent(EVENT_TYPES.CAR_UPDATED, {
          chatId,
          payload: {
            carId: targetCar.id,
            slug: buildCarSlug(targetCar),
            brand: targetCar.brand,
            model: targetCar.model,
            year: targetCar.year || null,
            number: targetCar.number || null,
            action: 'images_added',
            addedCount: uploadedCarImgs.length,
          },
        });
      }
    }

    return res.status(200).json({
      message: "Загружено",
      files: results
    });

  } catch (err) {
    console.log(err)
    logger("Ошибка загрузки изображения", err);
    res.status(500).json({message: 'Ошибка загрузки изображения'});
  }
});

router.post("/remove", authenticateAccessToken, async (req, res) => {
  try {

    const filename = req.body.filename;
    const removeType = req.body.type;

    const hashData = await validateData(req, res);
    if (!hashData && !req.user?.chatId) return;
    const chatId = hashData?.chatId || req.user?.chatId;


    if (!chatId) {
      return res.status(403).json({
        message: "Не авторизован",
      });
    }

    if (removeType === 'avatar') {
      const user = await Users.findOne({ where: { chatId } });
      if (!user) {
        return res.status(404).json({ message: "Пользователь не найден" });
      }
      if (user.avatarSource === 'custom' && user.avatar) {
        removeFile(user.avatar, process.env.IMAGES_DIR);
      }
      await user.update({ avatar: null, avatarSource: null });
      await logEvent(EVENT_TYPES.USER_UPDATED, {
        chatId,
        payload: { name: user.name || null, action: 'avatar_deleted' },
      });
      return res.status(200).json({ message: "Аватар удалён" });
    }

    if (!filename) {
      return res.status(500).json({
        message: "Данные для удаления не переданы",
      });
    }


    if (removeType === 'car') {
      const carImage = await CarsImages.findOne({
        where: { source: filename },
        include: [{ model: Cars, required: false }]
      });

      if (!carImage) {
        return res.status(404).json({ message: "Файл не найден" });
      }

      // Проверка прав: только владелец автомобиля или администратор
      const isOwner = carImage.car && String(carImage.car.chatId) === String(chatId);
      const isAdmin =
        String(process.env.ADMIN) === String(chatId) ||
        (Array.isArray(req.user?.roles) && req.user.roles.some((r) => r === 'ADMIN' || r === 'SUPERADMIN'));

      if (!isOwner && !isAdmin) {
        return res.status(403).json({ message: "Нет доступа для удаления этого файла" });
      }

      const folder = process.env.IMAGES_DIR;
      removeFile(filename, folder);

      await CarsImages.destroy({
        where: { id: carImage.id },
      });

      await logEvent(EVENT_TYPES.CAR_UPDATED, {
        chatId,
        payload: {
          carId: carImage.carId,
          slug: buildCarSlug(carImage.car),
          brand: carImage.car?.brand || null,
          model: carImage.car?.model || null,
          year: carImage.car?.year || null,
          number: carImage.car?.number || null,
          action: 'image_deleted',
        },
      });

      return res.status(200).json({
        message: "Файл удален",
      });
    }

    return res.status(200).json({
      message: "Удалено",
      filename
    });


  } catch (err) {
    logger("Ошибка удаления файла", err);
    return res.status(500).json({
      message: "Ошибка удаления файла",
    });
  }
});

router.post("/set-main-car-image", authenticateAccessToken, async (req, res) => {
  try {
    const hashData = await validateData(req, res);
    if (!hashData && !req.user?.chatId) return;
    const chatId = hashData?.chatId || req.user?.chatId;

    const { carId, imageId, source } = req.body || {};
    if (!carId || (!imageId && !source)) {
      return res.status(400).json({ message: "Не указаны данные автомобиля или фото" });
    }

    const car = await Cars.findOne({ where: { id: carId } });
    if (!car) {
      return res.status(404).json({ message: "Автомобиль не найден" });
    }

    const isOwner = String(car.chatId) === String(chatId);
    const isAdmin =
      String(process.env.ADMIN) === String(chatId) ||
      (Array.isArray(req.user?.roles) && req.user.roles.some((r) => r === 'ADMIN' || r === 'SUPERADMIN'));

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: "Нет прав на изменение фото этого автомобиля" });
    }

    const targetWhere = imageId ? { id: imageId, carId: car.id } : { source, carId: car.id };
    const targetImg = await CarsImages.findOne({ where: targetWhere });
    if (!targetImg) {
      return res.status(404).json({ message: "Фотография не найдена" });
    }

    await sequelize.transaction(async (t) => {
      await CarsImages.update({ isMain: false }, { where: { carId: car.id }, transaction: t });
      await CarsImages.update({ isMain: true }, { where: { id: targetImg.id }, transaction: t });
    });

    revalidateFrontends({ paths: ['/cars', `/cars/${buildCarSlug(car)}`] }).catch(() => {});

    return res.status(200).json({
      message: "Главное фото обновлено",
      imageId: targetImg.id,
      source: targetImg.source,
    });
  } catch (err) {
    logger("Ошибка установки главного фото авто", err);
    return res.status(500).json({ message: "Не удалось обновить главное фото" });
  }
});

router.post("/set-car-image-focal", authenticateAccessToken, async (req, res) => {
  try {
    const hashData = await validateData(req, res);
    if (!hashData && !req.user?.chatId) return;
    const chatId = hashData?.chatId || req.user?.chatId;

    const { carId, imageId, source, focalX, focalY } = req.body || {};
    if (!carId || (!imageId && !source)) {
      return res.status(400).json({ message: "Не указаны данные автомобиля или фото" });
    }

    const rawX = Number(focalX);
    const rawY = Number(focalY);
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      return res.status(400).json({ message: "Некорректные координаты кадра" });
    }

    const clampedX = Math.max(0, Math.min(100, Math.round(rawX)));
    const clampedY = Math.max(0, Math.min(100, Math.round(rawY)));

    const car = await Cars.findOne({ where: { id: carId } });
    if (!car) {
      return res.status(404).json({ message: "Автомобиль не найден" });
    }

    const isOwner = String(car.chatId) === String(chatId);
    const isAdmin =
      String(process.env.ADMIN) === String(chatId) ||
      (Array.isArray(req.user?.roles) && req.user.roles.some((r) => r === 'ADMIN' || r === 'SUPERADMIN'));

    if (!isOwner && !isAdmin) {
      return res.status(403).json({ message: "Нет прав на изменение фото этого автомобиля" });
    }

    const targetWhere = imageId ? { id: imageId, carId: car.id } : { source, carId: car.id };
    const targetImg = await CarsImages.findOne({ where: targetWhere });
    if (!targetImg) {
      return res.status(404).json({ message: "Фотография не найдена" });
    }

    await targetImg.update({ focalX: clampedX, focalY: clampedY });

    revalidateFrontends({ paths: ['/cars', `/cars/${buildCarSlug(car)}`] }).catch(() => {});

    return res.status(200).json({
      message: "Кадр фото обновлён",
      imageId: targetImg.id,
      source: targetImg.source,
      focalX: clampedX,
      focalY: clampedY,
    });
  } catch (err) {
    logger("Ошибка обновления кадра фото авто", err);
    return res.status(500).json({ message: "Не удалось обновить кадр фото" });
  }
});

export default router;
