// Without internet nobody can sign in again, so an unattended staff screen is locked with their password instead
// of being signed out. Only a slow one-way check of the password is kept, and only until they sign out.
const KEY = 'dc_lock';
const ROUNDS = 600000;
const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));

async function derive(password: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: ROUNDS }, key, 256));
}

export async function rememberForLock(password: string) {
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    localStorage.setItem(KEY, JSON.stringify({ salt: b64(salt), check: await derive(password, salt) }));
  } catch { /* the lock then needs the internet */ }
}
export function forgetLock() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } }
export const canUnlock = () => { try { return !!localStorage.getItem(KEY); } catch { return false; } };
export async function unlock(password: string): Promise<boolean> {
  try {
    const { salt, check } = JSON.parse(localStorage.getItem(KEY) || '');
    return (await derive(password, Uint8Array.from(atob(salt), c => c.charCodeAt(0)))) === check;
  } catch { return false; }
}
