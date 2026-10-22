/** sessionStorage 里存管理员口令的键名 */
export const ADMIN_TOKEN_KEY = "agent-code:admin-token";

export function readStoredToken(): string | null {
  if (typeof window === "undefined") {
    return null;
  }
  const value = window.sessionStorage.getItem(ADMIN_TOKEN_KEY);
  return value && value.length > 0 ? value : null;
}

export function writeStoredToken(token: string): void {
  window.sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
}

export function clearStoredToken(): void {
  window.sessionStorage.removeItem(ADMIN_TOKEN_KEY);
}
