import {generateInternalAdminToken} from './auth.js';

const COLLECTION_MAP = {
  blog_posts: {tags: ['blog'], paths: ['/blog', '/']},
  blog_categories: {tags: ['blog'], paths: ['/blog', '/']},
  partner: {tags: ['partners'], paths: ['/partners', '/']},
  partner_category: {tags: ['partners'], paths: ['/partners', '/']},
  products: {tags: ['products'], paths: ['/products', '/']},
  hero_slider: {tags: ['slider'], paths: ['/']},
};

const GLOBAL_MAP = {
  meet: {tags: ['meet'], paths: ['/meet', '/']},
  policy: {tags: ['settings'], paths: ['/policy']},
  technical_work: {tags: ['settings'], paths: ['/']},
};

function getFrontendOrigins() {
  const configured = process.env.REVALIDATE_ORIGINS
    ? process.env.REVALIDATE_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  if (configured.length) return configured;
  return ['http://127.0.0.1:3080', 'http://127.0.0.1:3090'];
}

export async function revalidateFrontends({tags = [], paths = [], all = false} = {}) {
  try {
    const token = await generateInternalAdminToken('ADMIN');
    const origins = getFrontendOrigins();
    const body = JSON.stringify({tags, paths, all});

    const results = await Promise.allSettled(
      origins.map(async (origin) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          const res = await fetch(`${origin}/api/revalidate`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body,
            signal: controller.signal,
          });
          return {origin, ok: res.ok, status: res.status};
        } finally {
          clearTimeout(timer);
        }
      }),
    );

    return results.map((r) => (r.status === 'fulfilled' ? r.value : {ok: false, error: r.reason?.message}));
  } catch (err) {
    console.error('[revalidate] Ошибка сброса кеша фронтенда:', err?.message || err);
    return [];
  }
}

export function revalidateByCollection(collection) {
  const target = COLLECTION_MAP[collection];
  if (!target) return Promise.resolve([]);
  return revalidateFrontends(target);
}

export function revalidateByGlobal(slug) {
  const target = GLOBAL_MAP[slug];
  if (!target) return Promise.resolve([]);
  return revalidateFrontends(target);
}
