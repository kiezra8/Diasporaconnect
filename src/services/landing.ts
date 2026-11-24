// Coming back from Google or from a link in an email. Read before Supabase clears the address, and
// moved to the right page when Supabase returned to the home page instead. Must be imported first in main.jsx.
const hash = typeof window === 'undefined' ? '' : window.location.hash.replace(/^#\/?/, '');
const p = new URLSearchParams(hash);
const type = p.get('type') || '';

export const LANDING = {
  /** '' when the page was opened normally */
  kind: p.get('error') || p.get('error_code') ? 'error'
    : !p.get('access_token') ? ''
    : type === 'recovery' ? 'recovery'
    : type ? 'email'          // signup, invite, magiclink, email_change
    : 'google',
  error: `${p.get('error') || ''} ${p.get('error_code') || ''} ${p.get('error_description') || ''}`,
};

if (LANDING.kind) {
  const target = LANDING.kind === 'recovery' ? '/reset-password' : '/signin';
  const here = window.location.pathname.replace(/\/$/, '');
  if (here !== target && !(LANDING.kind === 'error' && here === '/reset-password')) {
    window.history.replaceState(null, '', `${target}${window.location.search}${window.location.hash}`);
  }
}
