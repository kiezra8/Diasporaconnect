// Inside the phone apps (Google Play / App Store) a few things work differently from a web browser.
// On the website none of this runs.
import { Capacitor } from '@capacitor/core';

export const isNativeApp = Capacitor.isNativePlatform();

/** Links in emails (confirm email, reset password) always open the website. */
export const siteUrl = (): string => (isNativeApp ? 'https://diasporaconnectt.com' : window.location.origin);

const PORTAL: Record<string, string> = { ADMIN: '/admin', BOARD_MEMBER: '/board', SECRETARY: '/secretary', ACCOUNTANT: '/accountant', FARM_WORKER: '/farm', MEMBER: '/member' };

/** Saves a file on the phone and opens the share sheet (save to Files / Drive, WhatsApp, email, print). */
export async function shareFile(blob: Blob, name: string): Promise<void> {
  const [{ Filesystem, Directory }, { Share }] = await Promise.all([import('@capacitor/filesystem'), import('@capacitor/share')]);
  const data = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('The file could not be made.'));
    r.readAsDataURL(blob);
  });
  const path = name.replace(/[^\w.\- ]+/g, '_');
  const { uri } = await Filesystem.writeFile({ path, data, directory: Directory.Cache });
  try { await Share.share({ title: name, files: [uri] }); }
  catch (e: any) { if (!/cancel/i.test(String(e?.message || e))) throw e; }
}

/** A printable report (made for a print window) becomes a PDF to save or share. */
async function reportToPdf(html: string) {
  const title = (html.match(/<title>([^<]*)<\/title>/i)?.[1] || 'Report').trim();
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;background:#fff';
  document.body.appendChild(frame);
  try {
    const doc = frame.contentDocument!;
    // the report's own print button and automatic printing are not needed here
    const loaded = new Promise(r => { frame.onload = r; setTimeout(r, 1500); });
    doc.open(); doc.write(html.replace(/<script[\s\S]*?<\/script>/gi, '')); doc.close();
    await loaded;
    await new Promise(r => setTimeout(r, 300));
    const { jsPDF } = await import('jspdf');
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    await pdf.html(doc.body, { width: 555, windowWidth: 794, margin: [20, 20, 20, 20], autoPaging: 'text', html2canvas: { scale: 0.7, backgroundColor: '#ffffff' } });
    await shareFile(pdf.output('blob'), `${title.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_').slice(0, 60) || 'Report'}.pdf`);
  } catch (e: any) {
    window.alert(e?.message || 'The report could not be made.');
  } finally { frame.remove(); }
}

/** Run once when the app starts. */
export function startNativeApp() {
  if (!isNativeApp) return;
  document.documentElement.classList.add('native-app');

  // The app opens on sign-in (or straight into the portal), not on the public website's home page
  if (window.location.pathname === '/' || window.location.pathname === '/index.html') {
    let role = '';
    try { role = JSON.parse(localStorage.getItem('dc_user_session') || 'null')?.role || ''; } catch { /* signed out */ }
    window.history.replaceState(null, '', PORTAL[role] || '/signin');
  }

  // Android back button: back a page, or leave the app on the first page
  import('@capacitor/app').then(({ App }) => {
    App.addListener('backButton', ({ canGoBack }) => { if (canGoBack) window.history.back(); else App.exitApp(); });
  });

  // Print windows: the report is written into a stand-in window and becomes a PDF when "printed"
  const open = window.open.bind(window);
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    if (url && String(url) !== '' && String(url) !== 'about:blank') return open(url, target, features);
    let html = '';
    let made = false;
    const make = () => { if (!made) { made = true; reportToPdf(html); } };
    const stand: any = {
      document: { write: (h: string) => { html += h; }, writeln: (h: string) => { html += h + '\n'; }, open: () => { html = ''; }, close: () => {}, title: '' },
      focus: () => {}, close: () => {}, print: make, onload: null, addEventListener: () => {}, closed: false,
    };
    return stand as Window;
  }) as typeof window.open;
  // "Print" on a page (statement, share certificate, reports): that part of the screen becomes a PDF
  window.print = () => {
    const part = document.querySelector('main') || document.body;
    const styles = [...document.querySelectorAll('link[rel="stylesheet"], style')].map(n => n.outerHTML).join('');
    const title = part.querySelector('h1, h2, h3')?.textContent?.trim() || 'Diaspora Connect';
    const esc = (t: string) => t.replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]!));
    reportToPdf(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>${styles}</head><body style="background:#fff">${part.outerHTML}</body></html>`);
  };

  // Downloads (Excel, PDF, CSV): the file is saved and shared instead
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    if (this.hasAttribute('download') && /^(blob|data):/.test(this.href)) {
      const name = this.getAttribute('download') || 'Diaspora_Connect_file';
      fetch(this.href).then(r => r.blob()).then(b => shareFile(b, name)).catch(e => window.alert(e?.message || 'The file could not be saved.'));
      return;
    }
    return click.call(this);
  };
}
