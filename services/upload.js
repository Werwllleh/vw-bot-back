import {v4 as uuidv4} from "uuid";
import path from "path";
import fs from "fs";
import sharp from "sharp";
import heicConvert from "heic-convert";
import logger from "../functions/logger.js";

export const fileProcessing = async (file) => {
  if (!file) throw new Error('Файл отсутствует');

  const fileMimetype = file.mimetype || '';
  const fileFormat = (file.name || '').toLowerCase().trim().split('.').pop() || '';


  const imagesDir = path.resolve(process.env.IMAGES_DIR);
  const applicationsDir = path.resolve(process.env.APPLICATIONS_DIR);
  const tempDir = path.resolve(process.env.TEMP_DIR);

  if (!fs.existsSync(imagesDir)) fs.mkdirSync(imagesDir, {recursive: true});
  if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, {recursive: true});
  if (!fs.existsSync(applicationsDir)) fs.mkdirSync(applicationsDir, {recursive: true});

  const imageExtensions = ['heic', 'heif', 'jpg', 'jpeg', 'png', 'webp', 'avif', 'bmp', 'gif', 'tiff'];
  const isImage = fileMimetype.startsWith('image') || imageExtensions.includes(fileFormat);

  if (isImage) {
    const baseName = uuidv4();
    const outName = `${baseName}.webp`;
    const tmpName = `${baseName}-orig.${fileFormat || 'tmp'}`;

    const tmpPath = path.join(tempDir, tmpName);   // временный исходник
    const outPath = path.join(imagesDir, outName);   // итоговый webp

    await file.mv(tmpPath);

    try {
      const optimizedImageData = await optimizeImageToWebp(tmpPath, outPath);

      if (optimizedImageData && Object.values(optimizedImageData).length) {
        try {
          if (fs.existsSync(tmpPath)) {
            fs.unlink(tmpPath, (e) => {
              if (e) logger('Ошибка удаления оригинального изображения', e);
            });
          }
        } catch (e) {
          console.error(e);
        }
      }
      return {path: outPath, filename: outName};
    } catch (err) {
      console.error('Оптимизация завершилась с ошибкой:', err);
      const isHeic = fileFormat === 'heic' || fileFormat === 'heif' || /heic|heif/i.test(fileMimetype);
      if (isHeic) {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch (_) {}
        throw new Error('Не удалось обработать фото в формате HEIC. Попробуйте загрузить JPG или PNG.');
      }
      const fallbackPath = path.join(imagesDir, tmpName);
      try {
        if (fs.existsSync(tmpPath)) {
          fs.copyFileSync(tmpPath, fallbackPath);
          fs.unlinkSync(tmpPath);
        }
      } catch (copyErr) {
        console.error('Ошибка копирования резервного файла:', copyErr);
      }
      return {path: fallbackPath, filename: tmpName};
    }
  }

  if (fileMimetype.startsWith('application') || fileFormat) {
    const outName = `${uuidv4()}.${fileFormat || 'bin'}`;
    const outPath = path.join(applicationsDir, outName);
    await file.mv(outPath);
    return {path: outPath, filename: outName};
  }

  throw new Error('Неподдерживаемый файл');
};

const convertHeicToBuffer = async (inputPath) => {
  const inputBuffer = await fs.promises.readFile(inputPath);
  const outputBuffer = await heicConvert({
    buffer: inputBuffer,
    format: 'JPEG',
    quality: 0.92,
  });
  return Buffer.from(outputBuffer);
};

export const optimizeImageToWebp = async (inputPath, outputPath, opts = {}) => {
  const {quality = 88} = opts;

  if (!fs.existsSync(inputPath)) throw new Error('Файл не найден: ' + inputPath);

  const ext = path.extname(inputPath).toLowerCase();
  const isHeicExt = ext === '.heic' || ext === '.heif';

  const processSharp = (source) =>
    sharp(source, {unlimited: true})
      .rotate() // использовать Exif
      .resize(1920, 1920, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({quality})
      .withMetadata()
      .toFile(outputPath);

  if (isHeicExt) {
    try {
      const decoded = await convertHeicToBuffer(inputPath);
      return await processSharp(decoded);
    } catch (heicErr) {
      logger('heic-convert не смог декодировать файл, пробуем sharp напрямую', heicErr);
      return await processSharp(inputPath);
    }
  }

  try {
    return await processSharp(inputPath);
  } catch (err) {
    // Иногда iPhone-файлы имеют расширение .jpg/.tmp, но внутри HEIF/HEIC — пробуем heic-convert
    if (/heif|heic|bad seek|unsupported image format/i.test(String(err?.message || ''))) {
      const decoded = await convertHeicToBuffer(inputPath);
      return processSharp(decoded);
    }
    throw err;
  }
};

export const deleteFile = async (imageFile) => {
  return new Promise(async (resolve, reject) => {
    try {
      await fs.access(path.resolve(imageFile), (err) => {
        if (err) {
          console.log("Ошибка удаления изображения, файл не найден", err)
          logger("Ошибка удаления изображения, файл не найден", err);
          return reject(err);
        }
        fs.unlink(path.resolve(imageFile), (err) => {
          if (err) {
            console.log("Ошибка удаления изображения", err)
            logger("Ошибка удаления изображения", err);
            return reject(err);
          }
          resolve();
        });
      });
    } catch (err) {
      console.log("Ошибка при удалении изображения", err)
      logger("Ошибка при удалении изображения", err);
    }
  });
};

export const removeFile = (filename, folder = "upload") => {
  try {
    if (!filename) return false;

    const filePath = path.resolve(folder, filename);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log(`Файл удалён: ${filePath}`);
      return true;
    } else {
      console.warn(`Файл не найден: ${filePath}`);
      return false;
    }
  } catch (err) {
    console.error("Ошибка при удалении файла:", err);
    return false;
  }
}
