/**
 * Client-side image downscaling (islands only). Phone photos are 3–12MB; the
 * vision model reads a label just as well at ~2000px, and uploading a few
 * hundred KB is much faster on mobile data — and cheaper in image tokens.
 */

const MAX_DIMENSION = 2048;
const JPEG_QUALITY = 0.85;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read that image."));
    img.src = src;
  });
}

/**
 * Read a File into a JPEG data URL no larger than MAX_DIMENSION on its long
 * side. Falls back to the original data URL if the browser can't decode or
 * re-encode it (e.g. HEIC on some desktop browsers).
 */
export async function readImageFile(file: File): Promise<string> {
  const original = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error("Failed to read the selected image."));
    reader.readAsDataURL(file);
  });

  try {
    const img = await loadImage(original);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height));
    // Already small and already a JPEG: nothing to gain.
    if (scale === 1 && file.type === "image/jpeg") return original;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  } catch {
    return original;
  }
}
