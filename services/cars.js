import {Cars, CarsImages, Users} from "../models.js";
import {getRandomItems} from "../utils/utils.js";

const LAT_TO_CYR_PLATE = {
  A: 'А',
  B: 'В',
  E: 'Е',
  K: 'К',
  M: 'М',
  H: 'Н',
  O: 'О',
  P: 'Р',
  C: 'С',
  T: 'Т',
  Y: 'У',
  X: 'Х',
};

export const normalizeCarNumber = (value) =>
  String(value || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/[ABEKMHOPCTYX]/g, (ch) => LAT_TO_CYR_PLATE[ch] || ch);

export const addUserCar = async (chatId, data) => {
  if (!data) throw new Error("Нет данных для добавления автомобиля");

  return await Cars.create({
    brand: data.brand,
    model: data.model,
    year: parseInt(data.year),
    number: normalizeCarNumber(data.number),
    note: data.note?.trim(),
    drive2: data.drive2?.trim(),
    chatId,
  });
};

const PUBLIC_USER_ATTRIBUTES = ['id', 'name', 'color', 'instagram', 'avatar'];

export const getUserCar = async (number, carId) => {

  if (number) {
    const normalizedNumber = normalizeCarNumber(number);
    return await Cars.findOne({
      where: {number: normalizedNumber},
      include: [
        {
          model: Users,
          required: false,
          attributes: PUBLIC_USER_ATTRIBUTES,
        },
        {
          model: CarsImages,
          required: false,
        }
      ],
      order: [[CarsImages, 'isMain', 'DESC'], [CarsImages, 'id', 'ASC']],
    });
  }

  if (carId) {
    return await Cars.findOne({
      where: {id: carId},
      include: [
        {
          model: Users,
          required: false,
          attributes: PUBLIC_USER_ATTRIBUTES,
        },
        {
          model: CarsImages,
          required: false,
        }
      ],
      order: [[CarsImages, 'isMain', 'DESC'], [CarsImages, 'id', 'ASC']],
    });
  }

  if (!number || !carId) throw new Error("Данные по авто не переданы");

}

export const otherCars = async (count) => {
  const allCars = await Cars.findAll({
    attributes: { exclude: ['chatId'] },
    include: [
      {
        model: CarsImages,
        separate: true,
        order: [['isMain', 'DESC'], ['id', 'ASC']],
      }
    ]
  });

  const safeCount = count != null ? Math.min(Math.max(Number(count) || 1, 1), 50) : null;
  if (safeCount) {
    return getRandomItems(allCars, safeCount);
  }

  return allCars.slice(0, 50);
}

export const updateUserCar = async (carId, data) => {

  if (!carId) throw new Error("Не передан Id авто");

  const car = await Cars.findOne({
    where: {id: carId},
    include: [
      {
        model: CarsImages,
        required: false,
      }
    ]
  });

  if (!car) throw new Error("Автомобиль не найден");

  const normalizedNumber = data.number ? normalizeCarNumber(data.number) : car.number;
  if (normalizedNumber !== car.number) {
    const checkCar = await getUserCar(normalizedNumber);

    if (!checkCar) {
      await car.update({number: normalizedNumber});
    } else {
      throw new Error("Данный номер зарегистрирован");
    }
  }

  if (data.brand !== car.brand) {
    await car.update({brand: data.brand});
  }
  if (data.model !== car.model) {
    await car.update({model: data.model});
  }
  if (data.year !== car.year) {
    await car.update({year: data.year});
  }
  if (data.note !== car.note) {
    await car.update({note: data.note.trim()});
  }
  if (data.drive2 !== car.drive2) {
    await car.update({drive2: data.drive2.trim()});
  }

  return car;
}

export const addCarImage = async (carId, sources, focal = {}) => {
  try {
    // Если пришёл один файл — делаем массив
    const imageArray = Array.isArray(sources) ? sources : [sources];
    const rawX = Number(focal?.focalX);
    const rawY = Number(focal?.focalY);
    const focalX = Number.isFinite(rawX) ? Math.max(0, Math.min(100, Math.round(rawX))) : 50;
    const focalY = Number.isFinite(rawY) ? Math.max(0, Math.min(100, Math.round(rawY))) : 50;

    return await Promise.all(
      imageArray.map(source =>
        CarsImages.create({
          carId,
          source,
          focalX,
          focalY,
        })
      )
    );
  } catch (error) {
    console.error('Ошибка при добавлении изображений автомобиля:', error);
    throw error;
  }
};
