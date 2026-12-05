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
    const errorMsg = data?.message || data?.error || response.statusText || 'An unknown error occurred';
    throw new Error(errorMsg);
  }

  return data;
};

export const uploadWithProgress = (endpoint: string, formData: FormData, onProgress: (percent: number) => void): Promise<any> => {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `${API_BASE}${endpoint}`;
    
    xhr.open('POST', url, true);
    xhr.withCredentials = true;
    
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) {
        const percentComplete = Math.round((event.loaded / event.total) * 100);
        onProgress(percentComplete);
      }
    };
    
    xhr.onload = () => {
      let data;
      try {
        data = JSON.parse(xhr.responseText);
      } catch (err) {
        data = null;
      }
      
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data);
      } else {
        const errorMsg = data?.message || data?.error || xhr.statusText || 'Upload failed';
        reject(new Error(errorMsg));
      }
    };
    
    xhr.onerror = () => reject(new Error('Network error during upload'));
    
    xhr.send(formData);
  });
};
