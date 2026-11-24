// Human check (Cloudflare Turnstile) for sign-in, sign-up and password reset.
// Off until a site key is set here; the matching secret key goes in Supabase → Authentication → Attack Protection.
const SITE_KEY: string = import.meta.env.VITE_TURNSTILE_SITE_KEY || '';
const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let loading: Promise<any> | null = null;
const load = () => loading ||= new Promise((resolve, reject) => {
  const s = document.createElement('script');
  s.src = SRC;
  s.onload = () => resolve((window as any).turnstile);
  s.onerror = () => { loading = null; s.remove(); reject(new Error('The security check could not load. Check your internet.')); };
  document.head.appendChild(s);
});

/** A one-time token for Supabase, or undefined while the check is off. */
export async function captchaToken(): Promise<string | undefined> {
  if (!SITE_KEY) return undefined;
  const turnstile = await load();
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:9999';
  document.body.appendChild(box);
  try {
    return await new Promise<string>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The security check took too long. Try again.')), 120000);
      turnstile.render(box, {
        sitekey: SITE_KEY,
        appearance: 'interaction-only',
        callback: (token: string) => { clearTimeout(t); resolve(token); },
        'error-callback': () => { clearTimeout(t); reject(new Error('The security check failed. Try again.')); return true; },
      });
    });
  } finally { box.remove(); }
}
