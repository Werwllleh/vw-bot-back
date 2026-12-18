import express from 'express';
import {recordBlogView} from '../services/blog-views.js';

export const blogViewsRouter = express.Router();

// Засчитать уникальный просмотр статьи (дедупликация 24ч по SHA-256(IP + UA))
blogViewsRouter.post('/blog/:slug/view', async (req, res) => {
  try {
    const {slug} = req.params;
    const ip = req.ip || req.headers['x-forwarded-for'] || '';
    const userAgent = req.headers['user-agent'] || '';
    const result = await recordBlogView({slug, ip, userAgent});
    return res.status(200).json({ok: true, ...result});
  } catch (err) {
    console.error('blog view error:', err);
    return res.status(200).json({ok: false});
  }
});
