import crypto from 'crypto';
import sequelize from '../db.js';
import {PartnerClicks, PartnerViews} from '../models.js';
import {isLikelyBot} from './blog-views.js';

export const ALLOWED_PARTNER_CLICK_TARGETS = new Set([
  'phone',
  'site',
  'yandex_maps',
  'telegram',
  'vk',
  'instagram',
  'avito',
  'max',
  'email',
]);

const getMoscowDateString = (offsetDays = 0) => {
  const now = new Date();
  // Europe/Moscow = UTC+3
  const msk = new Date(now.getTime() + (3 * 60 * 60 * 1000) - offsetDays * 24 * 60 * 60 * 1000);
  return msk.toISOString().slice(0, 10);
};

const buildVisitorHash = (ip, userAgent) => {
  const salt = process.env.JWT_SECRET || 'vagclub21-partner-stats-salt';
  return crypto
    .createHmac('sha256', salt)
    .update(`${String(ip || '').trim()}|${String(userAgent || '').trim()}`)
    .digest('hex');
};

const normalizeSlug = (slug) => {
  const clean = String(slug || '').trim().slice(0, 200);
  if (!clean || !/^[a-z0-9_-]+$/i.test(clean)) return null;
  return clean;
};

const parseSinceDate = (daysParam) => {
  if (daysParam === 'all' || daysParam === '' || daysParam == null) return null;
  const n = Number(daysParam);
  if (!Number.isFinite(n) || n <= 0) return null;
  const clamped = Math.min(Math.floor(n), 3650);
  return getMoscowDateString(clamped - 1);
};

export const recordPartnerView = async ({slug, ip, userAgent}) => {
  const cleanSlug = normalizeSlug(slug);
  if (!cleanSlug) return {counted: false, reason: 'invalid_slug'};
  if (isLikelyBot(userAgent)) return {counted: false, reason: 'bot'};

  const visitorHash = buildVisitorHash(ip, userAgent);
  const viewDate = getMoscowDateString(0);

  const [, created] = await PartnerViews.findOrCreate({
    where: {slug: cleanSlug, visitorHash, viewDate},
    defaults: {slug: cleanSlug, visitorHash, viewDate},
  });

  return {counted: Boolean(created)};
};

export const recordPartnerClick = async ({slug, target, ip, userAgent}) => {
  const cleanSlug = normalizeSlug(slug);
  if (!cleanSlug) return {counted: false, reason: 'invalid_slug'};
  const cleanTarget = String(target || '').trim().toLowerCase();
  if (!ALLOWED_PARTNER_CLICK_TARGETS.has(cleanTarget)) {
    return {counted: false, reason: 'invalid_target'};
  }
  if (isLikelyBot(userAgent)) return {counted: false, reason: 'bot'};

  const visitorHash = buildVisitorHash(ip, userAgent);
  const clickDate = getMoscowDateString(0);

  await PartnerClicks.create({
    slug: cleanSlug,
    target: cleanTarget,
    visitorHash,
    clickDate,
  });

  return {counted: true};
};

// Сводная карта статистики по всем партнёрам за период (для /admin/partners)
export const getAllPartnersStatsMap = async ({days = 30} = {}) => {
  const sinceDate = parseSinceDate(days);
  const replacements = sinceDate ? {sinceDate} : {};
  const viewWhere = sinceDate ? 'WHERE "viewDate" >= :sinceDate' : '';
  const clickWhere = sinceDate ? 'WHERE "clickDate" >= :sinceDate' : '';

  const [[viewRows], [clickRows]] = await Promise.all([
    sequelize.query(
      `SELECT "slug", COUNT(*)::int AS "views" FROM "partner_views" ${viewWhere} GROUP BY "slug"`,
      {replacements},
    ),
    sequelize.query(
      `SELECT "slug", "target", COUNT(*)::int AS "clicks" FROM "partner_clicks" ${clickWhere} GROUP BY "slug", "target"`,
      {replacements},
    ),
  ]);

  const map = {};
  const ensure = (s) => {
    if (!map[s]) {
      map[s] = {views: 0, totalClicks: 0, ctr: 0, clicksByTarget: {}};
    }
    return map[s];
  };

  for (const row of viewRows) {
    ensure(row.slug).views = Number(row.views) || 0;
  }

  for (const row of clickRows) {
    const entry = ensure(row.slug);
    const cnt = Number(row.clicks) || 0;
    entry.clicksByTarget[row.target] = cnt;
    entry.totalClicks += cnt;
  }

  for (const entry of Object.values(map)) {
    entry.ctr = entry.views > 0 ? Number(((entry.totalClicks / entry.views) * 100).toFixed(1)) : 0;
  }

  return {
    days: sinceDate ? Number(days) : 'all',
    sinceDate,
    stats: map,
  };
};

// Детальная статистика по одному партнёру (с разбивкой по каналам и динамикой по дням)
export const getPartnerDetailedStats = async ({slug, days = 30} = {}) => {
  const cleanSlug = normalizeSlug(slug);
  if (!cleanSlug) {
    throw new Error('INVALID_SLUG');
  }

  const sinceDate = parseSinceDate(days);
  const replacements = sinceDate ? {slug: cleanSlug, sinceDate} : {slug: cleanSlug};
  const viewDateFilter = sinceDate ? 'AND "viewDate" >= :sinceDate' : '';
  const clickDateFilter = sinceDate ? 'AND "clickDate" >= :sinceDate' : '';

  const [[viewDailyRows], [clickDailyRows], [clickTargetRows]] = await Promise.all([
    sequelize.query(
      `SELECT "viewDate" AS "date", COUNT(*)::int AS "views"
       FROM "partner_views"
       WHERE "slug" = :slug ${viewDateFilter}
       GROUP BY "viewDate"
       ORDER BY "viewDate" ASC`,
      {replacements},
    ),
    sequelize.query(
      `SELECT "clickDate" AS "date", COUNT(*)::int AS "clicks"
       FROM "partner_clicks"
       WHERE "slug" = :slug ${clickDateFilter}
       GROUP BY "clickDate"
       ORDER BY "clickDate" ASC`,
      {replacements},
    ),
    sequelize.query(
      `SELECT "target", COUNT(*)::int AS "clicks"
       FROM "partner_clicks"
       WHERE "slug" = :slug ${clickDateFilter}
       GROUP BY "target"
       ORDER BY "clicks" DESC`,
      {replacements},
    ),
  ]);

  let views = 0;
  let totalClicks = 0;
  const clicksByTarget = {};
  const dailyMap = new Map();

  for (const row of viewDailyRows) {
    const cnt = Number(row.views) || 0;
    views += cnt;
    const prev = dailyMap.get(row.date) || {date: row.date, views: 0, clicks: 0};
    prev.views = cnt;
    dailyMap.set(row.date, prev);
  }

  for (const row of clickDailyRows) {
    const cnt = Number(row.clicks) || 0;
    const prev = dailyMap.get(row.date) || {date: row.date, views: 0, clicks: 0};
    prev.clicks = cnt;
    dailyMap.set(row.date, prev);
  }

  for (const row of clickTargetRows) {
    const cnt = Number(row.clicks) || 0;
    clicksByTarget[row.target] = cnt;
    totalClicks += cnt;
  }

  const daily = [...dailyMap.values()].sort((a, b) => a.date.localeCompare(b.date));
  const ctr = views > 0 ? Number(((totalClicks / views) * 100).toFixed(1)) : 0;

  return {
    slug: cleanSlug,
    days: sinceDate ? Number(days) : 'all',
    sinceDate,
    views,
    totalClicks,
    ctr,
    clicksByTarget,
    daily,
  };
};
