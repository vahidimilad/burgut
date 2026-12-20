export const ok = (body = { ok: true }) => ({ status: 200, body });
export const no = (status, error) => ({ status, body: { error } });
