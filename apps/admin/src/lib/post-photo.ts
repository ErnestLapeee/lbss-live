// Flatten the image on the editor's device. Only the resized JPEG leaves the
// browser, without the original file name, GPS tags or other camera metadata.
export async function postPhoto(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 15 * 1024 * 1024) {
    throw new Error('Choose a JPG, PNG or WebP under 15 MB.');
  }
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Cannot resize photos in this browser.');
    for (const width of [1600, 1280, 1024, 800, 600]) {
      const ratio = Math.min(1, width / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * ratio));
      canvas.height = Math.max(1, Math.round(image.height * ratio));
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.85, 0.72]) {
        const data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
        if (data && data.length <= 240000) return data;
      }
    }
    throw new Error('This photo is too large. Try a smaller crop.');
  } finally { image.close(); }
}
