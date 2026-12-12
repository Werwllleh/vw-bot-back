import {CMS_API, CMS_API_TOKEN} from "../utils/consts.js";
import axios from "axios";

export const createCmsPartner = async (data) => {
  const response = await fetch(
    `${CMS_API}/api/partner`,
    {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${CMS_API_TOKEN}`,
      },

      body: JSON.stringify(data),
    },
  );

  const result = await response.json().catch(() => null);

  if (!response.ok) {
    const error = new Error(
      result?.errors?.[0]?.message ||
      result?.message ||
      'Не удалось создать компанию в CMS',
    );

    error.status = response.status;
    error.data = result;

    throw error;
  }

  return result?.doc ?? result;
};

// Общее количество партнёров (компаний) в CMS — для статистики админки.
export const getPartnersCount = async () => {
  try {
    const response = await axios.get(`${CMS_API}/api/partner/c`, {params: {page: 1, limit: 1}});
    return Number(response?.data?.totalCount) || 0;
  } catch (error) {
    console.error('Ошибка получения количества партнёров из CMS:', error.message);
    return 0;
  }
};

export const getUserCompanyInfo = async (id) => {
  try {
    const response = await axios.get(`${CMS_API}/api/partner/${id}`);
    return response?.data || null;
  } catch (error) {
    if (error?.response?.status === 404) {
      return null;
    }
    console.error(`Ошибка запроса получения компании ${id}:`, error.message);
    return null;
  }
};
