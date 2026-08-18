/** Thin wrapper over the dbui API; every failure surfaces as an Error with .code/.needsPassword. */
async function request(path, options = {}) {
    const response = await fetch(`/api${path}`, {
        headers: options.body ? { 'content-type': 'application/json' } : undefined,
        ...options,
    });
    const text = await response.text();
    const payload = text ? JSON.parse(text) : {};
    if (!response.ok) {
        const error = new Error(payload.error?.message || `Request failed (${response.status})`);
        error.code = payload.error?.code || null;
        error.needsPassword = Boolean(payload.error?.needsPassword);
        error.status = response.status;
        throw error;
    }
    return payload;
}

export const discover = (ports) => request(`/discover${ports ? `?ports=${encodeURIComponent(ports)}` : ''}`);

export const connect = (body) => request('/connect', { method: 'POST', body: JSON.stringify(body) });

export const listDatabases = (connectionId) => request(`/connections/${connectionId}/databases`);

export const fetchSchema = (connectionId, database, schemas = []) => {
    const params = new URLSearchParams({ database });
    if (schemas.length) params.set('schemas', schemas.join(','));
    return request(`/connections/${connectionId}/schema?${params}`);
};

export const disconnect = (connectionId) =>
    request(`/connections/${connectionId}`, { method: 'DELETE' }).catch(() => ({ closed: false }));
