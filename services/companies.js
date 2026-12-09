import {Op} from 'sequelize';
import {Users, UserCompanies, CompanyAttachRequests} from '../models.js';
import {getUserCompanyInfo} from './cms.js';

// Прикреплена ли компания (companyId из CMS) хоть к какому-нибудь пользователю.
export const isCompanyClaimed = async (companyId) => {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) return false;
  const count = await UserCompanies.count({where: {companyId: id}});
  return count > 0;
};

// Прикрепление компании (companyId из CMS) к пользователю по chatId.
// Идемпотентно (unique userId+companyId). Бросает Error с кодом-строкой.
export const attachCompany = async (chatId, companyId) => {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_COMPANY_ID');

  const user = await Users.findOne({where: {chatId}});
  if (!user) throw new Error('USER_NOT_FOUND');

  // Проверяем, что такая компания есть в CMS (иначе прикрепляем «пустышку»).
  const company = await getUserCompanyInfo(id);
  if (!company) throw new Error('COMPANY_NOT_FOUND');

  const [row, created] = await UserCompanies.findOrCreate({
    where: {userId: user.id, companyId: id},
    defaults: {userId: user.id, companyId: id},
  });

  return {userId: user.id, companyId: row.companyId, created};
};

// Открепление компании от пользователя по chatId.
export const detachCompany = async (chatId, companyId) => {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_COMPANY_ID');

  const user = await Users.findOne({where: {chatId}});
  if (!user) throw new Error('USER_NOT_FOUND');

  const removed = await UserCompanies.destroy({where: {userId: user.id, companyId: id}});

  return {userId: user.id, companyId: id, removed: removed > 0};
};

const serializeAttachRequest = (row) => ({
  id: row.id,
  userId: row.userId,
  companyId: row.companyId,
  companyTitle: row.companyTitle || null,
  companySlug: row.companySlug || null,
  status: row.status,
  phone: row.phone || null,
  comment: row.comment || null,
  rejectReason: row.rejectReason || null,
  reviewedBy: row.reviewedBy || null,
  reviewedAt: row.reviewedAt || null,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  user: row.user
    ? {
        id: row.user.id,
        chatId: row.user.chatId,
        name: row.user.name,
        email: row.user.email || null,
        telegramUsername: row.user.telegramUsername || null,
        instagram: row.user.instagram || null,
        color: row.user.color || null,
      }
    : null,
});

export const getPendingAttachRequestsCount = async () => {
  return CompanyAttachRequests.count({where: {status: 'pending'}});
};

export const getMyAttachRequest = async (chatId, companyId) => {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_COMPANY_ID');

  const user = await Users.findOne({where: {chatId}});
  if (!user) throw new Error('USER_NOT_FOUND');

  const row = await CompanyAttachRequests.findOne({
    where: {userId: user.id, companyId: id},
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
  });

  return row ? serializeAttachRequest(row) : null;
};

export const createAttachRequest = async ({chatId, companyId, phone, comment = null}) => {
  const id = Number(companyId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_COMPANY_ID');

  const rawPhone = typeof phone === 'string' ? phone.trim() : '';
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length !== 11 || !/^[78]/.test(digits)) {
    throw new Error('INVALID_PHONE');
  }
  const normalizedPhone = `+7 (${digits.slice(1, 4)})-${digits.slice(4, 7)}-${digits.slice(7, 9)}-${digits.slice(9, 11)}`;

  const user = await Users.findOne({where: {chatId}});
  if (!user) throw new Error('USER_NOT_FOUND');

  const company = await getUserCompanyInfo(id);
  if (!company) throw new Error('COMPANY_NOT_FOUND');

  const claimed = await isCompanyClaimed(id);
  if (claimed) throw new Error('COMPANY_ALREADY_CLAIMED');

  const existingPending = await CompanyAttachRequests.findOne({
    where: {userId: user.id, companyId: id, status: 'pending'},
  });
  if (existingPending) throw new Error('REQUEST_ALREADY_PENDING');

  const trimmedComment = typeof comment === 'string' ? comment.trim().slice(0, 1000) : null;

  const row = await CompanyAttachRequests.create({
    userId: user.id,
    companyId: id,
    companyTitle: company.title || null,
    companySlug: company.slug || null,
    status: 'pending',
    phone: normalizedPhone,
    comment: trimmedComment || null,
  });

  return serializeAttachRequest(row);
};

export const listAttachRequests = async ({status = 'pending'} = {}) => {
  const where = {};
  if (status && ['pending', 'approved', 'rejected'].includes(status)) {
    where.status = status;
  }

  const rows = await CompanyAttachRequests.findAll({
    where,
    include: [
      {
        model: Users,
        as: 'user',
        attributes: ['id', 'chatId', 'name', 'email', 'telegramUsername', 'instagram', 'color'],
      },
    ],
    order: [['createdAt', 'DESC'], ['id', 'DESC']],
    limit: 200,
  });

  return rows.map(serializeAttachRequest);
};

export const approveAttachRequest = async ({requestId, adminChatId = null}) => {
  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_REQUEST_ID');

  const row = await CompanyAttachRequests.findByPk(id, {
    include: [{model: Users, as: 'user'}],
  });
  if (!row) throw new Error('REQUEST_NOT_FOUND');
  if (row.status !== 'pending') throw new Error('REQUEST_ALREADY_PROCESSED');
  if (!row.user) throw new Error('USER_NOT_FOUND');

  await attachCompany(row.user.chatId, row.companyId);

  const now = new Date();
  await row.update({
    status: 'approved',
    reviewedBy: adminChatId,
    reviewedAt: now,
  });

  // Отклоняем конкурирующие ожидающие заявки на ту же компанию
  await CompanyAttachRequests.update(
    {
      status: 'rejected',
      rejectReason: 'Компания уже привязана к другому пользователю',
      reviewedBy: adminChatId,
      reviewedAt: now,
    },
    {
      where: {
        companyId: row.companyId,
        status: 'pending',
        id: {[Op.ne]: row.id},
      },
    },
  );

  return serializeAttachRequest(row);
};

export const rejectAttachRequest = async ({requestId, adminChatId = null, rejectReason = null}) => {
  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('INVALID_REQUEST_ID');

  const row = await CompanyAttachRequests.findByPk(id, {
    include: [{model: Users, as: 'user'}],
  });
  if (!row) throw new Error('REQUEST_NOT_FOUND');
  if (row.status !== 'pending') throw new Error('REQUEST_ALREADY_PROCESSED');

  const trimmedReason = typeof rejectReason === 'string' ? rejectReason.trim().slice(0, 500) : null;

  await row.update({
    status: 'rejected',
    rejectReason: trimmedReason || null,
    reviewedBy: adminChatId,
    reviewedAt: new Date(),
  });

  return serializeAttachRequest(row);
};
