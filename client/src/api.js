const BASE = `${import.meta.env.VITE_API_URL || ''}/api`;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** API client bound to one session. `onUnauthorized` runs when the server rejects the session. */
export function createApi(token, onUnauthorized) {
  const authHeaders = () => (token ? { Authorization: `Bearer ${token}` } : {});

  // A failed connection becomes ApiError(0) so screens can say "could not reach the server".
  async function send(path, init) {
    try {
      return await fetch(`${BASE}${path}`, init);
    } catch {
      throw new ApiError(0, 'Could not reach the server. Check the connection and try again.');
    }
  }

  async function fileResponse(path) {
    const response = await send(path, { headers: authHeaders() });
    if (response.status === 401 && token) onUnauthorized?.();
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new ApiError(response.status, result.error || `Download failed (${response.status})`);
    }
    return response;
  }

  async function request(method, path, body) {
    const headers = authHeaders();
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await send(path, { method, headers, body: payload });
    if (response.status === 401 && token) onUnauthorized?.();
    const result = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new ApiError(response.status, result.error || `Request failed (${response.status})`);
    return result;
  }

  return {
    get: (path) => request('GET', path),
    post: (path, body = {}) => request('POST', path, body),
    patch: (path, body) => request('PATCH', path, body),
    put: (path, body) => request('PUT', path, body),
    /** Fetches an authenticated file, such as a ticket photo, as a Blob. */
    blob: async (path) => (await fileResponse(path)).blob(),
    /** Saves an authenticated file download, such as a CSV report. */
    async download(path, fileName) {
      const response = await fileResponse(path);
      const url = URL.createObjectURL(await response.blob());
      const link = Object.assign(document.createElement('a'), { href: url, download: fileName });
      link.click();
      URL.revokeObjectURL(url);
    },
  };
}

export const formatDate = (value, locale = 'en-IN') =>
  value ? new Date(value).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
