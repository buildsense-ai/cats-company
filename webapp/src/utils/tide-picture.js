export async function readPicture(file, square) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12*1024*1024)
    throw new Error('请选择 12 MB 以内的 JPG、PNG 或 WebP 图片。');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,(square ? 420 : 1440)/Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for (const quality of [.86,.7,.5]) {
      const src = canvas.toDataURL('image/webp',quality);
      if (src.length < (square ? 140000 : 440000)) return src;
    }
    throw new Error('图片细节过多，请选择尺寸更小的图片。');
  } finally { bitmap.close(); }
}
