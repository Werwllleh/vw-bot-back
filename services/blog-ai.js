import axios from 'axios';

const TONE_INSTRUCTIONS = {
  club: 'Живой, дружеский клубный стиль для своих — как рассказывает опытный участник автоклуба VAGClub21. Без пафоса и официоза, но грамотно и с уважением к читателю.',
  expert: 'Уверенный экспертный автомобильный стиль: чёткие факты, практическая польза, понятные технические детали без лишней воды.',
  story: 'Атмосферный репортажный стиль: передай эмоции, динамику события, детали машин и настроение участников клуба.',
};

const LENGTH_INSTRUCTIONS = {
  short: 'Короткая заметка: ориентировочно 250–400 слов, 2–3 подзаголовка.',
  medium: 'Полноценная статья: ориентировочно 500–750 слов, 3–5 подзаголовков.',
  long: 'Подробный материал: ориентировочно 850–1200 слов, 4–6 подзаголовков и практические выводы.',
};

function buildSystemPrompt({ tone, length, categoryTitle }) {
  const toneText = TONE_INSTRUCTIONS[tone] || TONE_INSTRUCTIONS.club;
  const lengthText = LENGTH_INSTRUCTIONS[length] || LENGTH_INSTRUCTIONS.medium;

  return [
    'Ты — редактор блога автоклуба VAGClub21 (сообщество владельцев автомобилей концерна VAG: Volkswagen, Audi, Skoda, SEAT, Porsche в Чувашии и Чебоксарах).',
    'Твоя задача — по кратким тезисам или пересказу автора написать готовую к публикации статью для сайта клуба.',
    '',
    'Требования к стилю и качеству:',
    `- Тон: ${toneText}`,
    `- Объём: ${lengthText}`,
    categoryTitle ? `- Тематика (рубрика): «${categoryTitle}».` : null,
    '- Пиши живым, естественным русским языком. Категорически избегай канцелярита и шаблонных вступлений вроде «В современном мире...», «Каждый автолюбитель знает...», «Подводя итог...».',
    '- Опирайся строго на факты из тезисов автора. Не выдумывай конкретные даты, цены, адреса, имена людей или технические цифры, которых не было во входных данных.',
    '- Разбивай текст на короткие абзацы (2–4 предложения), используй подзаголовки ## и ### (НЕ используй # H1 внутри текста статьи), маркированные списки (- ...), выделение **жирным** и при необходимости цитату (> ...).',
    '- Не вставляй в текст плейсхолдеры картинок вроде ![...](...) — фотографии редактор добавит отдельно в визуальном редакторе.',
    '',
    'Формат ответа — СТРОГО валидный JSON-объект без пояснений до или после него:',
    '{',
    '  "title": "Цепляющий честный заголовок до 70 символов",',
    '  "excerpt": "Короткий анонс для карточки статьи (2–3 предложения, 140–220 символов)",',
    '  "contentMarkdown": "Полный текст статьи в Markdown с ## подзаголовками, абзацами и списками",',
    '  "seoTitle": "SEO-заголовок до 65 символов",',
    '  "seoDescription": "SEO-описание для поисковиков 130–160 символов"',
    '}',
  ]
    .filter(Boolean)
    .join('\n');
}

function extractJsonObject(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    throw new Error('AI_EMPTY_RESPONSE');
  }

  // Убираем возможную обёртку ```json ... ```
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    // Пытаемся вырезать первый JSON-объект от { до }
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('AI_INVALID_JSON');
  }
}

function estimateReadingTime(markdown) {
  const words = String(markdown || '')
    .replace(/[#>*_`[\]()]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(words / 180));
}

const CONTEXT_INSTRUCTIONS = {
  blog: 'Раздел: статья для блога автоклуба VAGClub21. Используй выразительные абзацы, при необходимости подзаголовки ## / ### и списки.',
  product: 'Раздел: описание товара клубного магазина VAGClub21 (наклейки, ароматизаторы, мерч, аксессуары). Подчеркни качество, практическую пользу и особенности коротким маркированным списком.',
  partner: 'Раздел: описание компании-партнёра автоклуба VAGClub21 (автосервис, детейлинг, запчасти, тюнинг, услуги для владельцев VAG). Чётко расскажи об услугах, сильных сторонах и выгоде для одноклубников.',
  meet: 'Раздел: анонс или описание встречи автоклуба VAGClub21. Живой дружеский тон, акцент на атмосфере, программе и деталях для участников.',
  slider: 'Раздел: короткий текст для слайда на главной странице сайта. Максимально лаконично: 1–2 коротких предложения, без длинных списков и заголовков.',
  settings: 'Раздел: информационная или юридическая страница сайта (правила, политика, о клубе). Чётко, аккуратно, понятно и структурировано.',
  general: 'Раздел: текст для сайта автоклуба VAGClub21. Естественный, грамотный и структурированный русский язык.',
};

function buildRichTextSystemPrompt({ mode, context, tone }) {
  const toneText = TONE_INSTRUCTIONS[tone] || TONE_INSTRUCTIONS.club;
  const contextText = CONTEXT_INSTRUCTIONS[context] || CONTEXT_INSTRUCTIONS.general;
  const isImprove = mode === 'improve';

  return [
    'Ты — редактор контента сайта автоклуба VAGClub21 (сообщество владельцев VAG в Чувашии и Чебоксарах).',
    isImprove
      ? 'Твоя задача — улучшить, отредактировать или переписать существующий текст пользователя строго по его пожеланию, сохранив смысл и факты.'
      : 'Твоя задача — написать готовый к публикации текст по тезисам или задаче пользователя.',
    '',
    'Требования:',
    `- ${contextText}`,
    `- Тон: ${toneText}`,
    '- Пиши живым русским языком без канцелярита и шаблонных ИИ-вступлений («В современном мире...», «Автомобиль — это не просто...»).',
    '- Не выдумывай факты, цены, даты и характеристики, которых не было во входных данных.',
    '- Форматируй ответ в чистом Markdown (абзацы, при необходимости ## / ###, маркированные списки - ..., **жирный**, цитаты > ...). НЕ используй # H1, не добавляй плейсхолдеры картинок ![...] и не оборачивай весь ответ в ```markdown.',
    '- Верни ТОЛЬКО готовый текст без вводных фраз вроде «Вот ваш текст:» и без пояснений в конце.',
  ].join('\n');
}

function stripOuterMarkdownFence(rawText) {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.match(/^```(?:markdown|md)?\s*([\s\S]*?)```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export async function generateRichText({
  mode = 'generate',
  context = 'general',
  tone = 'club',
  prompt = '',
  currentText = '',
}) {
  const apiUrl = process.env.AGENTNEXUS_API_URL?.trim();
  const apiKey = process.env.AGENTNEXUS_API_KEY?.trim();
  const model = process.env.AGENTNEXUS_MODEL?.trim();

  if (!apiUrl || !apiKey || !model) {
    throw new Error('AI_NOT_CONFIGURED');
  }

  const cleanPrompt = String(prompt || '').trim();
  const cleanCurrent = String(currentText || '').trim();

  if (mode === 'improve') {
    if (cleanCurrent.length < 5) {
      throw new Error('TEXT_TOO_SHORT');
    }
  } else if (cleanPrompt.length < 5) {
    throw new Error('PROMPT_TOO_SHORT');
  }

  const userMessage =
    mode === 'improve'
      ? [
          cleanPrompt
            ? `Задача по улучшению текста: ${cleanPrompt}`
            : 'Улучши текст: сделай его более живым, грамотным, читаемым и аккуратно структурированным.',
          '',
          `Исходный текст:\n${cleanCurrent}`,
        ].join('\n')
      : [
          `Задача / тезисы:\n${cleanPrompt}`,
          cleanCurrent ? `\nТекущий черновик для контекста (если полезно):\n${cleanCurrent}` : '',
        ]
          .filter(Boolean)
          .join('\n');

  const response = await axios.post(
    apiUrl,
    {
      model,
      messages: [
        { role: 'system', content: buildRichTextSystemPrompt({ mode, context, tone }) },
        { role: 'user', content: userMessage },
      ],
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 120000,
    },
  );

  const rawContent = response?.data?.choices?.[0]?.message?.content;
  const markdown = stripOuterMarkdownFence(rawContent);

  if (!markdown) {
    throw new Error('AI_EMPTY_RESPONSE');
  }

  return {
    markdown,
    model,
  };
}

export async function generateBlogArticle({
  brief,
  categoryTitle = '',
  tone = 'club',
  length = 'medium',
  existingTitle = '',
}) {
  const apiUrl = process.env.AGENTNEXUS_API_URL?.trim();
  const apiKey = process.env.AGENTNEXUS_API_KEY?.trim();
  const model = process.env.AGENTNEXUS_MODEL?.trim();

  if (!apiUrl || !apiKey || !model) {
    throw new Error('AI_NOT_CONFIGURED');
  }

  const cleanBrief = String(brief || '').trim();
  if (cleanBrief.length < 10) {
    throw new Error('BRIEF_TOO_SHORT');
  }

  const userParts = [];
  if (existingTitle?.trim()) {
    userParts.push(`Рабочий заголовок (можно улучшить): ${existingTitle.trim()}`);
  }
  userParts.push(`Тезисы / пересказ для статьи:\n${cleanBrief}`);

  const response = await axios.post(
    apiUrl,
    {
      model,
      messages: [
        { role: 'system', content: buildSystemPrompt({ tone, length, categoryTitle }) },
        { role: 'user', content: userParts.join('\n\n') },
      ],
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      timeout: 120000,
    },
  );

  const rawContent = response?.data?.choices?.[0]?.message?.content;
  const parsed = extractJsonObject(rawContent);

  const title = String(parsed.title || existingTitle || '').trim();
  const contentMarkdown = String(parsed.contentMarkdown || parsed.content || '').trim();
  const excerpt = String(parsed.excerpt || '').trim();
  const seoTitle = String(parsed.seoTitle || title).trim();
  const seoDescription = String(parsed.seoDescription || excerpt).trim();

  if (!title || !contentMarkdown) {
    throw new Error('AI_INCOMPLETE_RESPONSE');
  }

  return {
    title,
    excerpt,
    contentMarkdown,
    seoTitle,
    seoDescription,
    readingTime: estimateReadingTime(contentMarkdown),
    model,
  };
}
