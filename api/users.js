import express from "express";
import logger from "../functions/logger.js";
import {authenticateAccessToken} from "../services/auth.js";
import {createUser, getUserInfo, userCarsData, updateUser} from "../services/users.js";
import {validateData} from "./protect.js";
import {logEvent, EVENT_TYPES, buildChanges} from "../services/events.js";

const router = express.Router();


router.post("/create-user", authenticateAccessToken, async (req, res) => {
  try {

    const hashData = await validateData(req, res);

    const userData = req.body.data;

    const chatId = hashData.chatId;
    const name = userData?.name?.trim();
    const instagram = userData?.instagram?.trim() || null;

    if (!chatId) {
      return res.status(500).json({
        message: 'Ошибка при создании пользователя',
      });
    }

    const checkUser = await getUserInfo(chatId);

    if (checkUser !== null) {
      logger('Пользователь уже был создан')
      return res.status(409).json({
        message: 'Пользователь уже был создан',
      });
    } else {

      if (!name) {
        return res.status(500).json({
          message: 'Имя не указано',
        });
      }

      const payload = {
        chatId: chatId,
        name: name,
        instagram: instagram,
      }

      const resCreateUser = await createUser(payload);


      if (Object.entries(resCreateUser).length) {
        await logEvent(EVENT_TYPES.USER_REGISTERED, {
          chatId,
          payload: {name, instagram, method: 'telegram'},
        });
        return res.status(200).json({
          message: 'Пользователь создан',
        });
      } else {
        return res.status(500).json({
          message: 'Ошибка при создании пользователя',
        });
      }
    }
  } catch (err) {
    logger('Ошибка при создании пользователя', err);
    return res.status(500).json({
      message: 'Ошибка при создании пользователя',
    });
  }
})

router.post("/user-cars", authenticateAccessToken, async (req, res) => {
  try {

    const hashData = await validateData(req, res);

    const userData = req.body.data;

    const chatId = hashData.chatId;

    if (!chatId) {
      return res.status(500).json({
        message: 'Ошибка при получении данных пользователя',
      });
    }

    const data = await userCarsData(chatId);

    if (data.length) {
      return res.status(200).json(data);
    } else {
      return res.status(200).json(null);
    }
  } catch (err) {
    console.log(err);
    logger('Ошибка при получении авто пользователя', err);
    return res.status(500).json({
      message: 'Ошибка при получении авто пользователя',
    });
  }
})

router.post("/update-user", authenticateAccessToken, async (req, res) => {
  try {
    const hashData = await validateData(req, res);

    const userData = req.body.data;

    const chatId = hashData.chatId;
    const name = userData?.name?.trim();
    const instagram = userData?.instagram?.trim() || null;

    if (!chatId) {
      return res.status(500).json({
        message: 'Ошибка при обновлении пользователя',
      });
    }

    const checkUser = await getUserInfo(chatId);

    if (!checkUser) {
      return res.status(500).json({
        message: 'Пользователь не найден',
      });
    }

    if (!name) {
      return res.status(500).json({
        message: 'Имя не указано',
      });
    }

    const payload = {
      name: name,
      instagram: instagram,
    }

    const resUpdateUser = await updateUser(chatId, payload);

    if (Object.entries(resUpdateUser).length) {
      const changes = buildChanges(checkUser, payload, [
        {key: 'name', label: 'Имя'},
        {key: 'instagram', label: 'Instagram'},
      ]);
      await logEvent(EVENT_TYPES.USER_UPDATED, {
        chatId,
        payload: {name, instagram, changes},
      });
      return res.status(200).json({
        message: 'Данные обновлены',
      });
    } else {
      return res.status(500).json({
        message: 'Ошибка при обновлении пользователя',
      });
    }
  } catch (err) {
    logger('Ошибка при обновлении пользователя', err);
    return res.status(500).json({
      message: 'Ошибка при обновлении пользователя',
    });
  }
})

// Данные только своего профиля — по токену, без чтения chatId из тела
router.post("/about-user", authenticateAccessToken, async (req, res) => {
  try {
    const hashData = await validateData(req, res);

    if (!hashData?.chatId) {
      return res.status(401).json({message: 'Не авторизован'});
    }

    const data = await getUserInfo(hashData.chatId);
    return res.status(200).json(data);
  } catch (err) {
    console.error('Ошибка получения данных пользователя', err);
    return res.status(500).json({message: 'Ошибка сервера'});
  }
})

export default router;
