const API_BASE = import.meta.env.VITE_API_URL || '/api';

export const fetchApi = async (endpoint: string, options: any = {}) => {
  const url = `${API_BASE}${endpoint}`;
  
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };

  const config = {
    ...options,
    headers,
    credentials: 'include', // Absolutely necessary to pass JWT cookies
  };

  if (config.body && typeof config.body === 'object' && !(config.body instanceof FormData)) {
    config.body = JSON.stringify(config.body);
  } else if (config.body instanceof FormData) {
    // Let browser set the correct multipart/form-data with boundary
    delete headers['Content-Type'];
  }

  const response = await fetch(url, config);
  
  let data;
  try {
    data = await response.json();
  } catch (err: any) {
    data = null;
  }

  if (!response.ok) {
    const errorMsg = data?.error || response.statusText || 'An unknown error occurred';
    throw new Error(errorMsg);
  }

  return data;
};
