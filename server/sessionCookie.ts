const secureCookie = process.env.NODE_ENV === 'production';

export const USER_SESSION_COOKIE = 'hkdplus_session';
export const ADMIN_SESSION_COOKIE = 'hkdplus_admin_session';

const cookieAttributes = (maxAge: number) => [
  'Path=/',
  'HttpOnly',
  'SameSite=Lax',
  `Max-Age=${maxAge}`,
  secureCookie ? 'Secure' : '',
].filter(Boolean).join('; ');

export const setSessionCookie = (res: any, name: string, token: string, maxAgeSeconds: number) => {
  res.append('Set-Cookie', `${name}=${encodeURIComponent(token)}; ${cookieAttributes(maxAgeSeconds)}`);
};

export const clearSessionCookie = (res: any, name: string) => {
  res.append('Set-Cookie', `${name}=; ${cookieAttributes(0)}`);
};

export const readCookie = (req: any, name: string) => {
  const header = String(req.headers?.cookie || '');
  for (const entry of header.split(';')) {
    const separator = entry.indexOf('=');
    if (separator < 0) continue;
    if (entry.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(entry.slice(separator + 1).trim());
    } catch {
      return '';
    }
  }
  return '';
};
