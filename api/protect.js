import express from "express";
import {authenticateAccessToken, verifyToken} from "../services/auth.js";
import {getUserInfo} from "../services/users.js";
import {getUserCompanyInfo} from "../services/cms.js";
import {getUserWithRoles} from "../services/roles.js";


export const protectRouter = express.Router();

protectRouter.use('/protect', (req, res, next) => {
  /*console.log('Request URL:', req.originalUrl);
  console.log('Request Type:', req.method);*/
  next();
});


export const validateData = async (req, res) => {
  const accessToken = req.cookies?.accessToken;

  if (!accessToken) {
    if (!res.headersSent) res.status(401).json({error: 'jwt expired'});
    return null;
  }

  try {
    const decoded = await verifyToken(accessToken);
    return decoded;
  } catch (err) {
    if (!res.headersSent) {
      if (err.name === 'TokenExpiredError' || err.code === 'ERR_JWT_EXPIRED') {
        res.status(401).json({error: 'jwt expired'});
      } else {
        res.status(401).json({error: 'jwt invalid'});
      }
    }
    return null;
  }
}


protectRouter.use('/protect', authenticateAccessToken);

protectRouter.post('/protect/user', async (req, res) => {

  const hashData = await validateData(req, res);
  if (!hashData) return;

  const userData = await getUserInfo(hashData.chatId);

  if (!userData) {
    return res.status(404).json({error: 'User not found'});
  }

  let userCompanies = []

  if (userData?.companies?.length) {
    for (const company of userData.companies) {
      try {
        const result = await getUserCompanyInfo(company.companyId);
        if (result) {
          userCompanies.push(result);
        }
      } catch (error) {
        console.error(`Ошибка при получении данных компании ${company.id}:`, error);
      }
    }
  }

  const rolesInfo = await getUserWithRoles(hashData.chatId);

  const publicApiBase = `${process.env.URL_FRONT || 'https://vagclub21.ru'}/api`;
  let resolvedPhoto = hashData.photo || null;
  if (userData?.avatar) {
    resolvedPhoto = /^https?:\/\//i.test(userData.avatar)
      ? userData.avatar
      : `${publicApiBase}/image/${userData.avatar}`;
  }

  res.status(200).json({
    user: {
      data: userData,
      userPhoto: resolvedPhoto,
      avatarSource: userData?.avatarSource || (hashData.photo ? 'telegram' : null),
      companies: userCompanies || [],
      roles: rolesInfo?.roles || []
    }
  });
});

export default protectRouter;
