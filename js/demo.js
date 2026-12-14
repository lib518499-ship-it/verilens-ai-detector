/**
 * 内置测试样本生成器：用于一键验证检测器各项能力
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type, payloadBytes) {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + payloadBytes.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, payloadBytes.length, false);
  out.set(typeBytes, 4);
  out.set(payloadBytes, 8);
  const crcInput = new Uint8Array(4 + payloadBytes.length);
  crcInput.set(typeBytes, 0);
  crcInput.set(payloadBytes, 4);
  view.setUint32(8 + payloadBytes.length, crc32(crcInput), false);
  return out;
}

function makeTextChunk(key, value) {
  const k = new TextEncoder().encode(key);
  const v = new TextEncoder().encode(value);
  const payload = new Uint8Array(k.length + 1 + v.length);
  payload.set(k, 0);
  payload[k.length] = 0;
  payload.set(v, k.length + 1);
  return makePngChunk('tEXt', payload);
}

function injectPngChunks(pngUint8, extraChunks) {
  // 在 IEND 之前插入新 chunks
  const iendLen = 12;
  const head = pngUint8.subarray(0, pngUint8.length - iendLen);
  const tail = pngUint8.subarray(pngUint8.length - iendLen);
  const extraLen = extraChunks.reduce((s, c) => s + c.length, 0);
  const merged = new Uint8Array(head.length + extraLen + tail.length);
  merged.set(head, 0);
  let ptr = head.length;
  for (const ch of extraChunks) {
    merged.set(ch, ptr);
    ptr += ch.length;
  }
  merged.set(tail, ptr);
  return merged;
}

function embedStealthAlphaWatermark(imageData, payloadText) {
  const { data, width, height } = imageData;
  const magic = new TextEncoder().encode('stealth_pnginfo');
  const payload = new TextEncoder().encode(payloadText);
  const bitLen = payload.length * 8;
  const header = new Uint8Array(magic.length + 4 + payload.length);
  header.set(magic, 0);
  const dv = new DataView(header.buffer);
  dv.setUint32(magic.length, bitLen, false);
  header.set(payload, magic.length + 4);

  // 先将所有 alpha 设为 255，再按列优先写入 LSB
  for (let i = 3; i < data.length; i += 4) data[i] = 255;

  let bitIdx = 0;
  const totalBits = header.length * 8;
  outer: for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (bitIdx >= totalBits) break outer;
      const byteVal = header[bitIdx >> 3];
      const bit = (byteVal >> (7 - (bitIdx & 7))) & 1;
      const p = (y * width + x) * 4;
      data[p + 3] = (data[p + 3] & 0xfe) | bit;
      bitIdx++;
    }
  }
}

export async function generateDemoAiFile() {
  const W = 512, H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 绘制平滑渐变 + 轻微周期性频域水印信号
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#0f172a');
  grad.addColorStop(0.5, '#1d4ed8');
  grad.addColorStop(1, '#7c3aed');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
  ctx.beginPath();
  ctx.arc(256, 230, 120, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.font = 'bold 26px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('VeriLens AI Watermark Demo', W / 2, 420);

  const imgData = ctx.getImageData(0, 0, W, H);
  // 嵌入轻微周期性高频正弦波（模拟频域水印）
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const wave = Math.round(5 * Math.sin(x * 0.785) * Math.cos(y * 0.785));
      imgData.data[p] = Math.min(255, Math.max(0, imgData.data[p] + wave));
      imgData.data[p + 1] = Math.min(255, Math.max(0, imgData.data[p + 1] + wave));
    }
  }

  // 嵌入真实可解码的 Stealth PNGInfo Alpha LSB 隐形水印
  embedStealthAlphaWatermark(
    imgData,
    '{"source":"VeriLens Demo","model":"SDXL-1.0","watermark":"stealth_pnginfo","note":"Hidden in Alpha LSB"}'
  );
  ctx.putImageData(imgData, 0, 0);

  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  const rawBytes = new Uint8Array(await blob.arrayBuffer());

  // 写入标准 PNG tEXt (SD parameters)、XMP (IPTC trainedAlgorithmicMedia) 与 caBX (C2PA 演示块)
  const sdParams = makeTextChunk(
    'parameters',
    'cyberpunk neon city reflection, ultra detailed, 8k\nNegative prompt: blurry, lowres\nSteps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 20261214, Model: sd_xl_base_1.0'
  );
  const xmpXml =
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
    '<rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:iptcExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" ' +
    'xmp:CreatorTool="Stable Diffusion XL Demo" ' +
    'iptcExt:DigitalSourceType="http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>' +
    '</rdf:RDF></x:xmpmeta>';
  const xmpChunk = makeTextChunk('XML:com.adobe.xmp', xmpXml);
  const c2paDemoChunk = makePngChunk(
    'caBX',
    new TextEncoder().encode('jumb c2pa c2ma c2pa.created claim_generator=VeriLens_C2PA_Demo/1.0 trainedAlgorithmicMedia')
  );

  const finalBytes = injectPngChunks(rawBytes, [sdParams, xmpChunk, c2paDemoChunk]);
  return new File([finalBytes], 'demo_ai_watermarked_sample.png', { type: 'image/png' });
}

export async function generateDemoNaturalFile() {
  const W = 512, H = 512;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');

  // 模拟自然风景色彩与非周期性传感器随机噪声
  const grad = ctx.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#38bdf8');
  grad.addColorStop(0.55, '#bae6fd');
  grad.addColorStop(0.56, '#15803d');
  grad.addColorStop(1, '#14532d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 添加非规律自然随机噪声（模拟相机 CMOS 散粒噪声）
  const imgData = ctx.getImageData(0, 0, W, H);
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < imgData.data.length; i += 4) {
    const n1 = Math.round((rand() - 0.5) * 26);
    const n2 = Math.round((rand() - 0.5) * 26);
    const n3 = Math.round((rand() - 0.5) * 26);
    imgData.data[i] = Math.min(255, Math.max(0, imgData.data[i] + n1));
    imgData.data[i + 1] = Math.min(255, Math.max(0, imgData.data[i + 1] + n2));
    imgData.data[i + 2] = Math.min(255, Math.max(0, imgData.data[i + 2] + n3));
    imgData.data[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
  return new File([blob], 'demo_natural_sample.jpg', { type: 'image/jpeg' });
}
