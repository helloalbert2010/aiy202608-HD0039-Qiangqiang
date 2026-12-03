const ACCESS_CODE_KEY = 'ji-ai-access-code-v1';

export function getArchiveAccessCode() {
  return sessionStorage.getItem(ACCESS_CODE_KEY) || '';
}

export function setArchiveAccessCode(code) {
  if (code) sessionStorage.setItem(ACCESS_CODE_KEY, code);
  else sessionStorage.removeItem(ACCESS_CODE_KEY);
}
