import type { ImageInput } from './analyze';

/** Downscales a screenshot and converts it to JPEG (on-device inference accepts only JPEG and PNG). */
export async function fileToImageInput(file: File, maxSide = 1024): Promise<{ input: ImageInput; previewUrl: string }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not read the image.');
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  return { input: { base64: dataUrl.split(',')[1], mimeType: 'image/jpeg' }, previewUrl: dataUrl };
}
