/**
 * 本地图像元数据与不可见隐写水印净化模块
 * 原理：
 * 1. 通过全新离屏 Canvas 重新渲染像素，彻底剥离 C2PA / JUMBF / XMP / IPTC / EXIF / PNG 文本块等全部文件级元数据
 * 2. 若图像无实质透明通道，将 Alpha 通道统一归位为 255，彻底清除 Stealth PNGInfo / NovelAI 等 Alpha LSB 隐写水印
 * 3. 对 RGB 最低有效位 (LSB) 进行肉眼无感的 ±1 微弱随机化，破坏 RGB LSB 隐写载荷
 * 4. 深度模式下额外执行轻微像素微扰与 JPEG 重编码，削弱弱空间域/周期性隐写信号
 */

export async function cleanImageWatermark(file, options = {}) {
  const {
    mode = 'standard', // 'standard' (PNG 近无损) | 'deep' (JPEG 92% 深度净化)
    clearRgbLsb = true,
  } = options;

  const bitmap = await createImageBitmap(file);
  const width = bitmap.width;
  const height = bitmap.height;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  const totalPixels = width * height;

  // 检测是否几乎全不透明（避免破坏真正的透明贴图/PNG 图标）
  let semiTransparent = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 254) semiTransparent++;
  }
  const hasRealTransparency = semiTransparent / Math.max(1, totalPixels) >= 0.01;

  // 生成加密级或轻量随机数缓冲（避免 Math.random 规律性）
  const randBuf = new Uint8Array(4096);
  crypto.getRandomValues(randBuf);
  let rIdx = 0;
  const nextByte = () => {
    if (rIdx >= randBuf.length) {
      crypto.getRandomValues(randBuf);
      rIdx = 0;
    }
    return randBuf[rIdx++];
  };

  for (let i = 0; i < data.length; i += 4) {
    if (!hasRealTransparency) {
      // 彻底清除 Alpha LSB 隐写水印
      data[i + 3] = 255;
    }

    if (mode === 'deep') {
      // 深度模式：施加 ±2 内的轻量抖动并随后 JPEG 重编码
      const d1 = (nextByte() % 5) - 2;
      const d2 = (nextByte() % 5) - 2;
      const d3 = (nextByte() % 5) - 2;
      data[i] = Math.min(255, Math.max(0, data[i] + d1));
      data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + d2));
      data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + d3));
    } else if (clearRgbLsb) {
      // 标准模式：仅随机化 RGB 最低 1 bit（最大误差 ±1/255，视觉无损）
      const rb = nextByte();
      data[i] = (data[i] & 0xfe) | (rb & 1);
      data[i + 1] = (data[i + 1] & 0xfe) | ((rb >> 1) & 1);
      data[i + 2] = (data[i + 2] & 0xfe) | ((rb >> 2) & 1);
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const outputMime = mode === 'deep' ? 'image/jpeg' : 'image/png';
  const outputExt = mode === 'deep' ? 'jpg' : 'png';
  const quality = mode === 'deep' ? 0.92 : undefined;

  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('图像重编码失败'))),
      outputMime,
      quality
    );
  });

  const baseName = file.name.replace(/\.[^.]+$/, '');
  const cleanedName = `${baseName}_cleaned.${outputExt}`;
  const cleanedFile = new File([blob], cleanedName, { type: outputMime });

  const actionsTaken = [
    '已剥离全部文件元数据（C2PA / XMP / IPTC / EXIF / PNG 文本块）',
    !hasRealTransparency
      ? '已重置 Alpha 通道为纯不透明（清除 Stealth Alpha LSB 隐写）'
      : '检测到真实透明区域，已保留 Alpha 透明通道',
  ];

  if (mode === 'deep') {
    actionsTaken.push('已执行 ±2 轻微像素微扰并重编码为全新 JPEG (92%)');
  } else if (clearRgbLsb) {
    actionsTaken.push('已清除并随机化 RGB 最低有效位（LSB 隐写载荷）');
  }

  return {
    file: cleanedFile,
    blob,
    fileName: cleanedName,
    originalSize: file.size,
    cleanedSize: blob.size,
    mode,
    actionsTaken,
  };
}
