import crypto from 'crypto';
import sequelize from '../db.js';
import {BlogPostViews} from '../models.js';

const BOT_UA_RE =
  /bot|crawler|spider|slurp|bingpreview|mediapartners|facebookexternalhit|telegrambot|whatsapp|vkshare|twitterbot|discordbot|headlesschrome|playwright|puppeteer|curl|wget|python-requests|axios|postman/i;

export const isLikelyBot = (userAgent = '') => {
  const ua = String(userAgent || '').trim();
  if (!ua || ua.length < 10) return true;
  return BOT_UA_RE.test(ua);
};

const getMoscowDateString = () => {
  const now = new Date();
  // Europe/Moscow = UTC+3
  const msk = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  return msk.toISOString().slice(0, 10);
};

const buildVisitorHash = (ip, userAgent) => {
  const salt = process.env.JWT_SECRET || 'vagclub21-views-salt';
  return crypto
    .createHmac('sha256', salt)
    .update(`${String(ip || '').trim()}|${String(userAgent || '').trim()}`)
    .digest('hex');
};

export const recordBlogView = async ({slug, ip, userAgent}) => {
  const cleanSlug = String(slug || '').trim().slice(0, 200);
  if (!cleanSlug || !/^[a-z0-9_-]+$/i.test(cleanSlug)) {
    return {counted: false, reason: 'invalid_slug'};
  }
  if (isLikelyBot(userAgent)) {
    return {counted: false, reason: 'bot'};
  }

  const visitorHash = buildVisitorHash(ip, userAgent);
  const viewDate = getMoscowDateString();

  const [, created] = await BlogPostViews.findOrCreate({
    where: {slug: cleanSlug, visitorHash, viewDate},
    defaults: {slug: cleanSlug, visitorHash, viewDate},
  });

  return {counted: Boolean(created)};
};

export const getAllBlogViewsMap = async () => {
  const [rows] = await sequelize.query(
    'SELECT "slug", COUNT(*)::int AS "views" FROM "blog_post_views" GROUP BY "slug"',
  );
  const map = {};
  for (const row of rows) {
    map[row.slug] = Number(row.views) || 0;
  }
  return map;
};
