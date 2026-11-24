// Chat photos and voice notes: kept in the private Supabase Storage bucket "chat".
import { supabase } from './supabase';
import { compressImage } from '../components/kyc/MemberKycPanel';

const BUCKET = 'chat';
export const MAX_VOICE_SECONDS = 120;

async function upload(memberId: string, scope: 'chat' | 'order', blob: Blob, type: string, ext: string): Promise<string> {
  const path = `${memberId}/${scope}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false });
  if (error) throw new Error(/bucket not found/i.test(error.message) ? 'Run the latest supabase/schema.sql in Supabase first.' : 'Could not send it. Check your internet and try again.');
  return path;
}

export async function uploadImage(memberId: string, scope: 'chat' | 'order', file: File): Promise<string> {
  const dataUrl = await compressImage(file, 1600, 0.75);
  const bin = atob(dataUrl.split(',')[1]);
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  return upload(memberId, scope, new Blob([bytes], { type: 'image/jpeg' }), 'image/jpeg', 'jpg');
}

export function uploadVoice(memberId: string, scope: 'chat' | 'order', blob: Blob): Promise<string> {
  const type = (blob.type || 'audio/webm').split(';')[0];
  const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : type.includes('mpeg') ? 'mp3' : 'webm';
  return upload(memberId, scope, blob, type, ext);
}

const cache = new Map<string, { url: string; until: number }>();
/** A private link that works for one hour. */
export async function mediaUrl(path: string): Promise<string> {
  const hit = cache.get(path);
  if (hit && hit.until > Date.now()) return hit.url;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, 3600);
  if (error || !data) throw new Error('Not available');
  cache.set(path, { url: data.signedUrl, until: Date.now() + 50 * 60000 });
  return data.signedUrl;
}
