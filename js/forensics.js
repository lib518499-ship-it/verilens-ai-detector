/**
 * 图像像素级与频域法医分析引擎
 * 1. Stealth PNGInfo / NovelAI 隐写水印解码（Alpha & RGB LSB 魔数检测）
 * 2. LSB 位平面统计与可视化
 * 3. 2D FFT 功率谱分析与周期性频域水印尖峰检测
 * 4. ELA (Error Level Analysis) 误差级别分析
 * 5. 高频噪声残差分析
 * 6. 综合评分与可解释报告生成
 */

const STEALTH_MAGICS = [
  { magic: 'stealth_pnginfo', mode: 'alpha', compressed: false, label: 'Stealth PNGInfo (Alpha LSB 未压缩)' },
  { magic: 'stealth_pngcomp', mode: 'alpha', compressed: true, label: 'Stealth PNGInfo / NovelAI (Alpha LSB Gzip)' },
  { magic: 'stealth_rgbinfo', mode: 'rgb', compressed: false, label: 'Stealth RGBInfo (RGB LSB 未压缩)' },
  { magic: 'stealth_rgbcomp', mode: 'rgb', compressed: true, label: 'Stealth RGBInfo (RGB LSB Gzip)' },
];

async function gunzipBytes(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const buf = await new Response(stream).arrayBuffer();
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  } catch {
    return null;
  }
}

/**
 * 读取列优先（column-major）的 LSB 比特流，兼容 Automatic1111 Stealth PNGInfo 与 NovelAI 隐写格式
 */
function readColumnMajorBits(imageData, mode, maxBytes) {
  const { data, width, height } = imageData;
  const out = new Uint8Array(maxBytes);
  let bitCount = 0;
  let byteIdx = 0;
  let currentByte = 0;

  outer: for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const p = (y * width + x) * 4;
      if (mode === 'alpha') {
        const bit = data[p + 3] & 1;
        currentByte = (currentByte << 1) | bit;
        bitCount++;
        if (bitCount === 8) {
          out[byteIdx++] = currentByte;
          currentByte = 0;
          bitCount = 0;
          if (byteIdx >= maxBytes) break outer;
        }
      } else {
        for (let c = 0; c < 3; c++) {
          const bit = data[p + c] & 1;
          currentByte = (currentByte << 1) | bit;
          bitCount++;
          if (bitCount === 8) {
            out[byteIdx++] = currentByte;
            currentByte = 0;
            bitCount = 0;
            if (byteIdx >= maxBytes) break outer;
          }
        }
      }
    }
  }
  return out.subarray(0, byteIdx);
}

async function detectStealthWatermark(imageData) {
  const decoder = new TextDecoder('iso-8859-1');
  const alphaHeader = readColumnMajorBits(imageData, 'alpha', 20);
  const rgbHeader = readColumnMajorBits(imageData, 'rgb', 20);

  for (const spec of STEALTH_MAGICS) {
    const header = spec.mode === 'alpha' ? alphaHeader : rgbHeader;
    const magicLen = spec.magic.length;
    if (header.length < magicLen + 4) continue;
    const prefix = decoder.decode(header.subarray(0, magicLen));
    if (prefix === spec.magic) {
      // 后 4 字节为载荷比特长度 (big-endian uint32)
      const bitLen =
        ((header[magicLen] << 24) >>> 0) +
        (header[magicLen + 1] << 16) +
        (header[magicLen + 2] << 8) +
        header[magicLen + 3];
      const payloadByteLen = Math.min(Math.ceil(bitLen / 8), 256 * 1024);
      let payloadText = null;

      if (payloadByteLen > 0 && payloadByteLen < 256 * 1024) {
        const full = readColumnMajorBits(imageData, spec.mode, magicLen + 4 + payloadByteLen);
        const payloadBytes = full.subarray(magicLen + 4, magicLen + 4 + payloadByteLen);
        if (spec.compressed) {
          payloadText = await gunzipBytes(payloadBytes);
        } else {
          payloadText = new TextDecoder('utf-8', { fatal: false }).decode(payloadBytes);
        }
      }

      return {
        detected: true,
        type: spec.label,
        magic: spec.magic,
        payloadLengthBytes: payloadByteLen,
        payload: payloadText ? payloadText.slice(0, 4000) : '[已检测到魔数，载荷解压失败或为空]',
      };
    }
  }

  return { detected: false, type: null, payload: null };
}

/**
 * LSB 位平面可视化 + 统计分析
 */
function analyzeLsb(imageData) {
  const { data, width, height } = imageData;
  const lsbImage = new ImageData(width, height);
  const out = lsbImage.data;

  let onesR = 0, onesG = 0, onesB = 0;
  let sameAdjR = 0;
  let total = width * height;
  let alphaLsbTransitions = 0;
  let nonOpaquePixels = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r0 = data[i] & 1;
      const g0 = data[i + 1] & 1;
      const b0 = data[i + 2] & 1;
      const a = data[i + 3];

      onesR += r0;
      onesG += g0;
      onesB += b0;

      if (a < 254) nonOpaquePixels++;
      if (x > 0) {
        const prev = i - 4;
        if ((data[prev] & 1) === r0) sameAdjR++;
        if ((data[prev + 3] & 1) !== (a & 1)) alphaLsbTransitions++;
      }

      // 将 LSB 放大到 0 / 255 便于视觉观察隐藏图案
      out[i] = r0 * 255;
      out[i + 1] = g0 * 255;
      out[i + 2] = b0 * 255;
      out[i + 3] = 255;
    }
  }

  const ratioR = onesR / total;
  const ratioG = onesG / total;
  const ratioB = onesB / total;
  const adjCorr = sameAdjR / Math.max(1, total - height);

  // 如果图片几乎全不透明 (a=254 或 255)，但 Alpha LSB 存在大量 0/1 切换，高度疑似 Alpha 隐写水印
  const alphaHasHiddenBits = nonOpaquePixels / total < 0.01 && alphaLsbTransitions > total * 0.05;

  return {
    lsbImage,
    ratioR: Number(ratioR.toFixed(4)),
    ratioG: Number(ratioG.toFixed(4)),
    ratioB: Number(ratioB.toFixed(4)),
    adjCorr: Number(adjCorr.toFixed(4)),
    alphaHasHiddenBits,
    alphaLsbTransitions,
  };
}

/**
 * 1D Cooley-Tukey Radix-2 FFT (in-place)
 */
function fft1d(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < len / 2; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + len / 2] * wRe - im[i + j + len / 2] * wIm;
        const vIm = re[i + j + len / 2] * wIm + im[i + j + len / 2] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + len / 2] = uRe - vRe;
        im[i + j + len / 2] = uIm - vIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        wIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
      }
    }
  }
}

/**
 * 2D FFT 频谱分析（取中心 256x256 灰度图 + Hann 窗）
 */
function analyzeFft2d(imageData) {
  const N = 256;
  const { data, width, height } = imageData;
  const startX = Math.max(0, Math.floor((width - N) / 2));
  const startY = Math.max(0, Math.floor((height - N) / 2));

  const re = new Float64Array(N * N);
  const im = new Float64Array(N * N);

  // 采样并施加 Hann 窗减少边界泄漏
  for (let y = 0; y < N; y++) {
    const sy = Math.min(height - 1, startY + Math.floor((y * Math.min(height, N)) / N));
    const wy = 0.5 * (1 - Math.cos((2 * Math.PI * y) / (N - 1)));
    for (let x = 0; x < N; x++) {
      const sx = Math.min(width - 1, startX + Math.floor((x * Math.min(width, N)) / N));
      const wx = 0.5 * (1 - Math.cos((2 * Math.PI * x) / (N - 1)));
      const p = (sy * width + sx) * 4;
      const gray = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      re[y * N + x] = gray * wx * wy;
    }
  }

  // 行变换
  const rowRe = new Float64Array(N);
  const rowIm = new Float64Array(N);
  for (let y = 0; y < N; y++) {
    const off = y * N;
    rowRe.set(re.subarray(off, off + N));
    rowIm.fill(0);
    fft1d(rowRe, rowIm);
    re.set(rowRe, off);
    im.set(rowIm, off);
  }

  // 列变换
  const colRe = new Float64Array(N);
  const colIm = new Float64Array(N);
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      colRe[y] = re[y * N + x];
      colIm[y] = im[y * N + x];
    }
    fft1d(colRe, colIm);
    for (let y = 0; y < N; y++) {
      re[y * N + x] = colRe[y];
      im[y * N + x] = colIm[y];
    }
  }

  // fftshift + log magnitude
  const mag = new Float64Array(N * N);
  let maxMag = 0;
  let midHighSum = 0;
  let midHighCount = 0;
  const half = N / 2;

  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const sy = (y + half) % N;
      const sx = (x + half) % N;
      const idx = y * N + x;
      const m = Math.log1p(Math.hypot(re[idx], im[idx]));
      mag[sy * N + sx] = m;
      if (m > maxMag) maxMag = m;

      const dx = sx - half;
      const dy = sy - half;
      const r = Math.hypot(dx, dy);
      // 避开中心低频和十字轴线（边界效应）
      if (r >= 24 && r <= 115 && Math.abs(dx) > 4 && Math.abs(dy) > 4) {
        midHighSum += m;
        midHighCount++;
      }
    }
  }

  const meanMidHigh = midHighSum / Math.max(1, midHighCount);
  let varSum = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = x - half;
      const dy = y - half;
      const r = Math.hypot(dx, dy);
      if (r >= 24 && r <= 115 && Math.abs(dx) > 4 && Math.abs(dy) > 4) {
        const d = mag[y * N + x] - meanMidHigh;
        varSum += d * d;
      }
    }
  }
  const stdMidHigh = Math.sqrt(varSum / Math.max(1, midHighCount));

  // 统计中高频异常尖峰（周期性频域水印或生成模型上采样网格伪影）
  let peakCount = 0;
  let maxZScore = 0;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const dx = x - half;
      const dy = y - half;
      const r = Math.hypot(dx, dy);
      if (r >= 24 && r <= 115 && Math.abs(dx) > 4 && Math.abs(dy) > 4) {
        const z = (mag[y * N + x] - meanMidHigh) / Math.max(1e-6, stdMidHigh);
        if (z > maxZScore) maxZScore = z;
        if (z > 4.2) peakCount++;
      }
    }
  }

  // 生成伪彩色频谱图
  const fftImage = new ImageData(N, N);
  const out = fftImage.data;
  for (let i = 0; i < N * N; i++) {
    const v = Math.min(1, Math.max(0, mag[i] / Math.max(1e-6, maxMag)));
    // 蓝-青-黄-白热力映射
    const r = Math.round(255 * Math.pow(v, 2.2));
    const g = Math.round(255 * Math.pow(v, 1.15));
    const b = Math.round(255 * Math.min(1, v * 1.4 + 0.08));
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = 255;
  }

  return {
    fftImage,
    peakCount,
    maxZScore: Number(maxZScore.toFixed(2)),
    meanMidHigh: Number(meanMidHigh.toFixed(2)),
  };
}

/**
 * 高频噪声残差分析（3x3 拉普拉斯高通滤波）
 */
function analyzeNoiseResidual(imageData) {
  const { data, width, height } = imageData;
  const noiseImage = new ImageData(width, height);
  const out = noiseImage.data;

  let sumAbs = 0;
  let sumSq = 0;
  let count = 0;

  // 计算灰度并提取高通残差
  const gray = new Float32Array(width * height);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const lap =
        4 * gray[idx] -
        gray[idx - 1] -
        gray[idx + 1] -
        gray[idx - width] -
        gray[idx + width];
      const absLap = Math.abs(lap);
      sumAbs += absLap;
      sumSq += lap * lap;
      count++;

      const vis = Math.min(255, Math.round(absLap * 6));
      const p = idx * 4;
      out[p] = Math.round(vis * 0.35);
      out[p + 1] = Math.round(vis * 0.85);
      out[p + 2] = vis;
      out[p + 3] = 255;
    }
  }

  const meanNoise = sumAbs / Math.max(1, count);
  const stdNoise = Math.sqrt(sumSq / Math.max(1, count));

  return {
    noiseImage,
    meanNoise: Number(meanNoise.toFixed(2)),
    stdNoise: Number(stdNoise.toFixed(2)),
  };
}

/**
 * ELA (Error Level Analysis) 误差级别分析
 */
async function analyzeEla(sourceCanvas) {
  const width = sourceCanvas.width;
  const height = sourceCanvas.height;
  const origCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const origData = origCtx.getImageData(0, 0, width, height).data;

  const jpegUrl = sourceCanvas.toDataURL('image/jpeg', 0.90);
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = jpegUrl;
  });

  const tmpCanvas = document.createElement('canvas');
  tmpCanvas.width = width;
  tmpCanvas.height = height;
  const tmpCtx = tmpCanvas.getContext('2d', { willReadFrequently: true });
  tmpCtx.drawImage(img, 0, 0, width, height);
  const compData = tmpCtx.getImageData(0, 0, width, height).data;

  const elaImage = new ImageData(width, height);
  const out = elaImage.data;
  let diffSum = 0;
  let highDiffPixels = 0;
  const total = width * height;

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const dr = Math.abs(origData[p] - compData[p]);
    const dg = Math.abs(origData[p + 1] - compData[p + 1]);
    const db = Math.abs(origData[p + 2] - compData[p + 2]);
    const avg = (dr + dg + db) / 3;
    diffSum += avg;
    if (avg > 12) highDiffPixels++;

    // 放大 14 倍便于肉眼识别差异区域
    out[p] = Math.min(255, Math.round(dr * 14));
    out[p + 1] = Math.min(255, Math.round(dg * 14));
    out[p + 2] = Math.min(255, Math.round(db * 14));
    out[p + 3] = 255;
  }

  return {
    elaImage,
    meanError: Number((diffSum / Math.max(1, total)).toFixed(2)),
    highErrorRatio: Number(((highDiffPixels / Math.max(1, total)) * 100).toFixed(2)),
  };
}

/**
 * 综合研判引擎
 */
function buildVerdict(meta, stealth, lsb, fft, noise, ela) {
  const checks = [];
  const watermarkTags = [];

  // 1. C2PA / Content Credentials
  if (meta.hasC2PA) {
    watermarkTags.push('C2PA 内容凭证');
    checks.push({
      title: 'C2PA / Content Credentials 数字凭证',
      status: 'detected',
      statusLabel: '已检测到凭证',
      detail: `发现 JUMBF/C2PA 结构${meta.c2paDetails.actions.length ? `（动作：${meta.c2paDetails.actions.slice(0, 4).join(', ')}）` : ''}。这是行业标准的机器可识别数字来源凭证。`,
    });
  } else {
    checks.push({
      title: 'C2PA / Content Credentials 数字凭证',
      status: 'neutral',
      statusLabel: '未发现',
      detail: '未在文件中发现 C2PA / JUMBF 签名块（注：社交平台转存或截图会移除 C2PA 凭证）。',
    });
  }

  // 2. IPTC / XMP AI 声明
  if (meta.hasExplicitAiDeclaration) {
    watermarkTags.push('IPTC AI 声明');
    checks.push({
      title: 'IPTC / XMP 机器可读 AI 标识',
      status: 'detected',
      statusLabel: '明确标注 AI 生成',
      detail: `检测到标准化 AI 声明字段：${meta.iptcSources.join(', ') || meta.xmpFields.DigitalSourceType}。`,
    });
  } else {
    checks.push({
      title: 'IPTC / XMP 机器可读 AI 标识',
      status: 'neutral',
      statusLabel: '未发现',
      detail: '未在 XMP/IPTC 元数据中找到 trainedAlgorithmicMedia 等官方 AI 标注。',
    });
  }

  // 3. Stealth 隐写水印
  if (stealth.detected) {
    watermarkTags.push('Stealth LSB 隐形水印');
    checks.push({
      title: 'Stealth 隐写水印（Alpha/RGB LSB 解码）',
      status: 'detected',
      statusLabel: '已解码隐藏水印',
      detail: `成功识别 ${stealth.type}，魔数 "${stealth.magic}"，隐藏载荷约 ${stealth.payloadLengthBytes} 字节。`,
    });
  } else if (lsb.alphaHasHiddenBits) {
    watermarkTags.push('疑似 Alpha LSB 隐写');
    checks.push({
      title: 'Stealth 隐写水印（Alpha/RGB LSB 解码）',
      status: 'warn',
      statusLabel: '发现异常位平面',
      detail: `图片几乎完全不透明，但 Alpha 通道最低有效位存在 ${lsb.alphaLsbTransitions} 次高频跳变，疑似包含非标准隐写水印。`,
    });
  } else {
    checks.push({
      title: 'Stealth 隐写水印（Alpha/RGB LSB 解码）',
      status: 'neutral',
      statusLabel: '未发现',
      detail: `未匹配到常见 Stealth PNGInfo / NovelAI 隐写魔数；RGB 通道 LSB 空间相关性为 ${lsb.adjCorr}。`,
    });
  }

  // 4. AI 工具元数据指纹
  if (meta.detectedAiTools.length > 0) {
    watermarkTags.push(`工具指纹: ${meta.detectedAiTools[0]}`);
    checks.push({
      title: 'AI 生成软件元数据指纹',
      status: 'detected',
      statusLabel: `命中 ${meta.detectedAiTools.length} 项`,
      detail: `在 PNG 文本块 / XMP / EXIF 中识别到生成工具特征：${meta.detectedAiTools.join('、')}。`,
    });
  } else {
    checks.push({
      title: 'AI 生成软件元数据指纹',
      status: 'neutral',
      statusLabel: '未命中',
      detail: '未在公开文本元数据中发现 Stable Diffusion、ComfyUI、Midjourney、DALL-E、Firefly 等已知标记。',
    });
  }

  // 5. 2D FFT 频域周期性水印/伪影分析
  const fftSuspicious = fft.peakCount >= 14 || fft.maxZScore >= 6.2;
  const fftModerate = !fftSuspicious && (fft.peakCount >= 6 || fft.maxZScore >= 4.8);
  if (fftSuspicious) {
    watermarkTags.push('频域周期性尖峰');
    checks.push({
      title: '2D FFT 频谱与周期性水印特征',
      status: 'warn',
      statusLabel: '检测到频域尖峰',
      detail: `中高频段出现 ${fft.peakCount} 个显著异常尖峰（最高 Z-Score = ${fft.maxZScore}），常见于频域不可见水印或扩散模型/GAN 上采样周期性伪影。`,
    });
  } else if (fftModerate) {
    checks.push({
      title: '2D FFT 频谱与周期性水印特征',
      status: 'warn',
      statusLabel: '轻度异常',
      detail: `中高频段检测到 ${fft.peakCount} 个局部尖峰（最高 Z-Score = ${fft.maxZScore}），可能来自规则纹理、JPEG 块效应或轻度生成伪影。`,
    });
  } else {
    checks.push({
      title: '2D FFT 频谱与周期性水印特征',
      status: 'ok',
      statusLabel: '频谱分布自然',
      detail: `中高频段未见明显周期性尖峰（尖峰数 ${fft.peakCount}，最高 Z-Score = ${fft.maxZScore}）。`,
    });
  }

  // 6. 相机硬件 EXIF 与高频噪声/ELA
  if (meta.hasCameraExif) {
    checks.push({
      title: '真实相机硬件 EXIF 信息',
      status: 'ok',
      statusLabel: '存在拍摄参数',
      detail: `检测到设备 ${[meta.exif.Make, meta.exif.Model].filter(Boolean).join(' ')} 及曝光参数（如 ISO/光圈/快门），支持实拍来源（注：EXIF 可被伪造或保留于局部修图）。`,
    });
  } else {
    checks.push({
      title: '真实相机硬件 EXIF 信息',
      status: 'neutral',
      statusLabel: '缺失硬件参数',
      detail: '未检测到相机型号与曝光参数。AI 生成图通常缺失硬件 EXIF，但微信/网页压缩图同样会剥离 EXIF，因此不单独作为判定依据。',
    });
  }

  checks.push({
    title: '高频噪声残差 & ELA 误差级别',
    status: noise.meanNoise < 2.2 ? 'warn' : 'neutral',
    statusLabel: noise.meanNoise < 2.2 ? '画面异常平滑' : '常规范围',
    detail: `高频噪声均值 ${noise.meanNoise}（标准差 ${noise.stdNoise}）；ELA 平均误差 ${ela.meanError}（高差异像素占比 ${ela.highErrorRatio}%）。可切换左侧视图观察局部重绘痕迹。`,
  });

  // === 水印总结 ===
  const hasHardWatermark = meta.hasC2PA || meta.hasExplicitAiDeclaration || stealth.detected || meta.detectedAiTools.length > 0;
  const hasSoftWatermark = lsb.alphaHasHiddenBits || fftSuspicious;

  let watermarkResult;
  if (hasHardWatermark) {
    watermarkResult = {
      level: 'danger',
      badge: '已检出',
      headline: '检测到明确的机器可识别水印 / 凭证',
      summary: '图片中存在可被机器直接解析的标准化凭证、生成元数据或隐写水印载荷，详见下方提取数据。',
      tags: watermarkTags,
    };
  } else if (hasSoftWatermark) {
    watermarkResult = {
      level: 'warn',
      badge: '疑似存在',
      headline: '检测到疑似不可见水印的统计/频域特征',
      summary: '未发现公开明文元数据，但在 LSB 位平面或 2D FFT 频谱中观察到非自然周期性特征，可能存在隐写或频域水印。',
      tags: watermarkTags,
    };
  } else {
    watermarkResult = {
      level: 'ok',
      badge: '未检出',
      headline: '未检测到公开标准的机器可读水印',
      summary: '未发现 C2PA、IPTC AI 标注、开源生成元数据或常见 Stealth 隐写水印。（注意：闭源专有神经水印如 SynthID 需官方服务校验）',
      tags: ['无 C2PA', '无 Stealth 隐写', '无已知 AI 元数据'],
    };
  }

  // === AI 生成可能性综合评分（0 - 100）===
  let score = 20; // 基础先验
  let confidence = '低置信度（仅基于启发式统计信号）';

  if (meta.hasExplicitAiDeclaration || stealth.detected) {
    score = 98;
    confidence = '极高置信度（存在确定性机器可读 AI 证据）';
  } else if (meta.detectedAiTools.length > 0) {
    score = 95;
    confidence = '极高置信度（存在明确的 AI 生成工具元数据）';
  } else if (meta.hasC2PA && !meta.hasCameraExif) {
    score = 78;
    confidence = '中高置信度（含 C2PA 凭证，请展开核对签发者与动作）';
  } else {
    // 无确定性元数据时，仅用启发式信号谨慎打分，绝不虚高到 90+
    if (fftSuspicious) score += 26;
    else if (fftModerate) score += 12;

    if (lsb.alphaHasHiddenBits) score += 20;
    if (noise.meanNoise < 2.2) score += 14;
    else if (noise.meanNoise > 8.5) score -= 8;

    if (meta.hasCameraExif) {
      score -= 18;
      confidence = '中等置信度（含相机硬件 EXIF，且未检出 AI 元数据）';
    } else if (meta.fileNameHint) {
      score += 10;
    }

    score = Math.max(8, Math.min(79, Math.round(score)));
  }

  let aiHeadline, aiSummary, aiLevel;
  if (score >= 85) {
    aiLevel = 'danger';
    aiHeadline = '极高可能为 AI 生成图像';
    aiSummary = '已命中确定性的机器可读 AI 生成元数据、内容凭证或隐写水印，可基本确认为 AI 生成或经由 AI 工具处理。';
  } else if (score >= 55) {
    aiLevel = 'warn';
    aiHeadline = '存在一定 AI 生成或深度编辑嫌疑';
    aiSummary = '未发现明文 AI 元数据，但频谱、位平面或噪声分布出现异常信号。建议结合 ELA 热力图与 2D FFT 频谱做人工复核。';
  } else if (score >= 30) {
    aiLevel = 'neutral';
    aiHeadline = '证据不足，无法断定为 AI 生成';
    aiSummary = '未发现明确的 AI 元数据或显著频域水印特征。若该图经过社交平台压缩或截图，原始水印可能已被清除。';
  } else {
    aiLevel = 'ok';
    aiHeadline = '偏向真实拍摄或常规无 AI 痕迹图像';
    aiSummary = '未检出 AI 元数据与水印，且频谱、噪声或硬件 EXIF 特征更接近常规自然图像。';
  }

  return {
    watermarkResult,
    aiResult: {
      score,
      level: aiLevel,
      headline: aiHeadline,
      confidence,
      summary: aiSummary,
    },
    checks,
  };
}

/**
 * 将本地开源视觉检测模型结果与基础元数据/法医研判进行融合
 */
export function fuseVisionResult(baseVerdict, meta, visionResult) {
  if (!visionResult) return baseVerdict;

  const aiProb = visionResult.aiProbability; // 0 - 100
  const hasHardAiEvidence = meta.hasExplicitAiDeclaration || meta.detectedAiTools.length > 0;

  let fusedScore;
  let confidence;

  if (hasHardAiEvidence) {
    fusedScore = Math.max(baseVerdict.aiResult.score, Math.round(aiProb));
    confidence = `极高置信度（元数据强证据 + 本地视觉模型 ${aiProb}% AI）`;
  } else {
    // 无元数据（典型场景：截图 / 微信压缩图），以视觉神经网络结果为主导（占 80%），结合传统法医分（20%）
    fusedScore = Math.round(aiProb * 0.82 + baseVerdict.aiResult.score * 0.18);
    fusedScore = Math.max(1, Math.min(99, fusedScore));
    if (aiProb >= 80 || aiProb <= 20) {
      confidence = `中高置信度（已结合本地视觉神经网络 ${visionResult.modelKey.toUpperCase()} 分析，适用于截图/无元数据图）`;
    } else {
      confidence = `中等置信度（视觉模型判定处于边界区间：${aiProb}% AI，建议结合 Gemini SynthID 交叉复核）`;
    }
  }

  let level, headline, summary;
  if (fusedScore >= 80) {
    level = 'danger';
    headline = '极高可能为 AI 生成图像';
    summary = hasHardAiEvidence
      ? '同时命中确定性 AI 元数据/水印与本地视觉神经网络高置信度识别。'
      : `虽无公开元数据（可能经过截图或压缩），但本地开源视觉模型给出 ${aiProb}% 的 AI 生成概率，画面呈现较明显 AI 生成视觉特征。`;
  } else if (fusedScore >= 55) {
    level = 'warn';
    headline = '较大可能为 AI 生成或经 AI 深度编辑';
    summary = `本地视觉神经网络识别为 ${aiProb}% AI 概率，存在一定 AI 画面特征。建议结合下方 Gemini 官方 SynthID 入口交叉核验。`;
  } else if (fusedScore >= 35) {
    level = 'neutral';
    headline = '特征介于真实与 AI 之间，建议人工复核';
    summary = `本地视觉神经网络给出 ${aiProb}% AI 概率，画面特征不具压倒性偏向，建议结合上下文来源与官方核验通道判断。`;
  } else {
    level = 'ok';
    headline = '偏向真实拍摄或非 AI 生成图像';
    summary = `未检出 AI 元数据/水印，且本地视觉神经网络识别为 ${visionResult.realProbability}% 真实拍摄概率。`;
  }

  const visionStatus = aiProb >= 75 ? 'detected' : aiProb >= 45 ? 'warn' : 'ok';
  const visionLabel = aiProb >= 75 ? `视觉判定 ${aiProb}% AI` : aiProb >= 45 ? `疑似 (${aiProb}% AI)` : `偏向真实 (${visionResult.realProbability}%)`;

  const visionCheck = {
    title: `本地 AI 视觉神经网络检测（${visionResult.modelName}）`,
    status: visionStatus,
    statusLabel: visionLabel,
    detail: `模型 ${visionResult.modelId} 离线推理结果：AI 生成概率 ${aiProb}% / 真实拍摄概率 ${visionResult.realProbability}%。该检测基于像素语义与微观纹理，不受截图或元数据清除影响。`,
  };

  // 移除旧的视觉模型条目（避免重复），插到第一条
  const filteredChecks = baseVerdict.checks.filter((c) => !c.title.startsWith('本地 AI 视觉神经网络检测'));

  return {
    watermarkResult: baseVerdict.watermarkResult,
    aiResult: {
      score: fusedScore,
      level,
      headline,
      confidence,
      summary,
    },
    checks: [visionCheck, ...filteredChecks],
  };
}

export async function analyzeImageForensics(file, meta, onProgress = () => {}) {
  onProgress('解码图像像素数据...');
  const bitmap = await createImageBitmap(file);

  // 原图全尺寸 canvas（用于 Stealth 隐写检测，不能缩放！）
  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = bitmap.width;
  fullCanvas.height = bitmap.height;
  const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
  fullCtx.drawImage(bitmap, 0, 0);
  const fullImageData = fullCtx.getImageData(0, 0, bitmap.width, bitmap.height);

  onProgress('扫描 Stealth 隐写水印 (Alpha / RGB LSB)...');
  const stealth = await detectStealthWatermark(fullImageData);

  // 为耗时像素可视化生成适中尺寸工作画布（最大边 768px）
  const maxDim = 768;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const workW = Math.max(16, Math.round(bitmap.width * scale));
  const workH = Math.max(16, Math.round(bitmap.height * scale));

  const workCanvas = document.createElement('canvas');
  workCanvas.width = workW;
  workCanvas.height = workH;
  const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  workCtx.drawImage(bitmap, 0, 0, workW, workH);
  const workImageData = workCtx.getImageData(0, 0, workW, workH);

  onProgress('分析 LSB 位平面分布...');
  const lsb = analyzeLsb(fullImageData.width * fullImageData.height <= 1200 * 1200 ? fullImageData : workImageData);

  onProgress('执行 2D FFT 频谱与周期性水印分析...');
  const fft = analyzeFft2d(fullImageData);

  onProgress('计算高频噪声残差...');
  const noise = analyzeNoiseResidual(workImageData);

  onProgress('执行 ELA (Error Level Analysis) 误差级别分析...');
  const ela = await analyzeEla(workCanvas);

  bitmap.close();

  const verdict = buildVerdict(meta, stealth, lsb, fft, noise, ela);

  return {
    dimensions: { width: fullCanvas.width, height: fullCanvas.height },
    stealth,
    lsbStats: {
      ratioR: lsb.ratioR,
      ratioG: lsb.ratioG,
      ratioB: lsb.ratioB,
      adjCorr: lsb.adjCorr,
      alphaHasHiddenBits: lsb.alphaHasHiddenBits,
    },
    fftStats: {
      peakCount: fft.peakCount,
      maxZScore: fft.maxZScore,
      meanMidHigh: fft.meanMidHigh,
    },
    noiseStats: {
      meanNoise: noise.meanNoise,
      stdNoise: noise.stdNoise,
    },
    elaStats: {
      meanError: ela.meanError,
      highErrorRatio: ela.highErrorRatio,
    },
    visuals: {
      originalCanvas: workCanvas,
      fftImage: fft.fftImage,
      elaImage: ela.elaImage,
      lsbImage: lsb.lsbImage,
      noiseImage: noise.noiseImage,
    },
    verdict,
  };
}
