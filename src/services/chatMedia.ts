// Chat photos and voice notes: kept in the private Supabase Storage bucket "chat".
import { supabase } from './supabase';
import { keepBlob, localUrl } from './mediaStore';

/** Shrinks a photo to a JPEG data URL before it is sent. */
export function compressImage(file: File, maxSide = 900, quality = 0.7): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('Please choose an image file (JPG or PNG).'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not open the image.'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Image processing is not supported in this browser.'));
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

const BUCKET = 'chat';
export const MAX_VOICE_SECONDS = 120;

async function upload(memberId: string, scope: 'chat' | 'order', blob: Blob, type: string, ext: string): Promise<string> {
  const path = `${memberId}/${scope}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false });
  if (error) throw new Error(/bucket not found/i.test(error.message) ? 'Run the latest supabase/schema.sql in Supabase first.' : 'Could not send it. Check your internet and try again.');
  await keepBlob(path, blob);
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

/** Opens from this device; downloaded the first time. */
export const mediaUrl = localUrl;
