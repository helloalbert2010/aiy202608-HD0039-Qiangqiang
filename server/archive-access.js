import { createHash, timingSafeEqual } from 'node:crypto';

export function isAuthorized(request, code) {
  const authorization = request.headers.get('authorization') || '';
  if (!authorization.startsWith('Bearer ')) return false;
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(authorization.slice(7)), digest(code));
}
