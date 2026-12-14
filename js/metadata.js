/**
 * 二进制级图像元数据与机器可识别水印解析器
 * 支持：PNG (tEXt/iTXt/zTXt/caBX/eXIf), JPEG (APP1 EXIF/XMP, APP11 C2PA/JUMBF, COM), WebP (RIFF)
 */

const textDecoderUtf8 = new TextDecoder('utf-8', { fatal: false });
const textDecoderLatin1 = new TextDecoder('iso-8859-1');

const AI_TOOL_SIGNATURES = [
  { name: 'OpenAI / DALL-E / ChatGPT', pattern: /\b(dall-?e|openai|chatgpt|gpt-image)\b/i },
  { name: 'Google Imagen / Gemini / SynthID', pattern: /\b(imagen|gemini|synthid|made with google ai)\b/i },
  { name: 'Midjourney', pattern: /\b(midjourney)\b/i },
  { name: 'Adobe Firefly / Generative Fill', pattern: /\b(firefly|generative fill|adobe generative)\b/i },
  { name: 'Stable Diffusion / A1111 / Forge', pattern: /(steps:\s*\d+,\s*sampler:|cfg scale:|sd-metadata|automatic1111|stable diffusion|sdxl)/i },
  { name: 'ComfyUI', pattern: /("class_type"\s*:\s*"(KSampler|CheckpointLoaderSimple|CLIPTextEncode)"|\bcomfyui\b)/i },
  { name: 'NovelAI', pattern: /\b(novelai)\b/i },
  { name: 'InvokeAI', pattern: /\b(invokeai)\b/i },
  { name: 'Flux / Black Forest Labs', pattern: /\b(black forest labs|flux\.?1)\b/i },
  { name: 'Microsoft Designer / Bing Image Creator', pattern: /\b(microsoft designer|bing image creator)\b/i },
  { name: 'ByteDance 即梦 / Seedream', pattern: /\b(jimeng|seedream|dreamina|bytedance)\b|即梦/i },
  { name: 'Kuaishou 可灵 / Kolors', pattern: /\b(kling|kolors)\b|可灵/i },
  { name: 'Ideogram / Leonardo / Recraft', pattern: /\b(ideogram|leonardo\.ai|recraft)\b/i },
];

const IPTC_AI_TYPES = [
  'trainedAlgorithmicMedia',
  'compositeWithTrainedAlgorithmicMedia',
  'algorithmicMedia',
  'digitalArt',
];

function readUint16(view, offset, littleEndian = false) {
  return view.getUint16(offset, littleEndian);
}

function readUint32(view, offset, littleEndian = false) {
  return view.getUint32(offset, littleEndian);
}

async function inflateZlib(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    return null;
  }
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    const buf = await new Response(stream).arrayBuffer();
    return textDecoderUtf8.decode(buf);
  } catch {
    return null;
  }
}

function detectFormat(bytes) {
  if (bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return 'PNG';
  }
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'JPEG';
  }
  if (bytes.length >= 12 &&
      textDecoderLatin1.decode(bytes.subarray(0, 4)) === 'RIFF' &&
      textDecoderLatin1.decode(bytes.subarray(8, 12)) === 'WEBP') {
    return 'WEBP';
  }
  if (bytes.length >= 12 && textDecoderLatin1.decode(bytes.subarray(4, 8)) === 'ftyp') {
    return 'AVIF/HEIF';
  }
  return 'UNKNOWN';
}

async function parsePngChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  const textChunks = {};
  let hasC2paChunk = false;
  let c2paRawBytes = [];
  let exifBytes = null;

  let offset = 8;
  while (offset + 8 <= bytes.length) {
    const length = readUint32(view, offset, false);
    const type = textDecoderLatin1.decode(bytes.subarray(offset + 4, offset + 8));
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > bytes.length) break;

    const data = bytes.subarray(dataStart, dataEnd);
    chunks.push({ type, length });

    if (type === 'tEXt') {
      const nul = data.indexOf(0);
      if (nul > 0) {
        const key = textDecoderLatin1.decode(data.subarray(0, nul));
        const val = textDecoderLatin1.decode(data.subarray(nul + 1));
        textChunks[key] = val;
      }
    } else if (type === 'zTXt') {
      const nul = data.indexOf(0);
      if (nul > 0 && nul + 2 < data.length) {
        const key = textDecoderLatin1.decode(data.subarray(0, nul));
        const compMethod = data[nul + 1];
        if (compMethod === 0) {
          const inflated = await inflateZlib(data.subarray(nul + 2));
          textChunks[key] = inflated ?? `[zTXt compressed ${length} bytes]`;
        }
      }
    } else if (type === 'iTXt') {
      const nul1 = data.indexOf(0);
      if (nul1 > 0 && nul1 + 3 < data.length) {
        const key = textDecoderLatin1.decode(data.subarray(0, nul1));
        const compFlag = data[nul1 + 1];
        // skip compression method (1 byte), language tag (null-terminated), translated keyword (null-terminated)
        const nul2 = data.indexOf(0, nul1 + 3);
        const nul3 = nul2 >= 0 ? data.indexOf(0, nul2 + 1) : -1;
        if (nul3 >= 0) {
          const payload = data.subarray(nul3 + 1);
          if (compFlag === 1) {
            const inflated = await inflateZlib(payload);
            textChunks[key] = inflated ?? `[iTXt compressed ${payload.length} bytes]`;
          } else {
            textChunks[key] = textDecoderUtf8.decode(payload);
          }
        }
      }
    } else if (type === 'caBX') {
      hasC2paChunk = true;
      c2paRawBytes.push(data);
    } else if (type === 'eXIf') {
      exifBytes = data;
    }

    offset = dataEnd + 4; // skip CRC
    if (type === 'IEND') break;
  }

  return { chunks, textChunks, hasC2paChunk, c2paRawBytes, exifBytes };
}

function parseJpegSegments(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segments = [];
  const comments = [];
  let xmpStrings = [];
  let exifBytes = null;
  let hasC2paSegment = false;
  let c2paRawBytes = [];

  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xFF) break;
    while (offset < bytes.length && bytes[offset] === 0xFF) offset++;
    if (offset >= bytes.length) break;
    const marker = bytes[offset++];

    if (marker === 0xD9 || marker === 0xDA) break; // EOI or SOS
    if (marker >= 0xD0 && marker <= 0xD7) continue; // RST
    if (offset + 2 > bytes.length) break;

    const length = readUint16(view, offset, false);
    const dataStart = offset + 2;
    const dataEnd = offset + length;
    if (dataEnd > bytes.length) break;

    const data = bytes.subarray(dataStart, dataEnd);
    segments.push({ marker: `0xFF${marker.toString(16).toUpperCase()}`, length });

    if (marker === 0xE1) {
      // APP1: EXIF or XMP
      const prefix6 = textDecoderLatin1.decode(data.subarray(0, 6));
      if (prefix6 === 'Exif\0\0') {
        exifBytes = data.subarray(6);
      } else {
        const header = textDecoderLatin1.decode(data.subarray(0, Math.min(35, data.length)));
        if (header.includes('http://ns.adobe.com/xap/1.0/')) {
          const nul = data.indexOf(0);
          if (nul >= 0) {
            xmpStrings.push(textDecoderUtf8.decode(data.subarray(nul + 1)));
          }
        }
      }
    } else if (marker === 0xEB) {
      // APP11: JPEG XT / JUMBF / C2PA
      const ascii = textDecoderLatin1.decode(data.subarray(0, Math.min(128, data.length)));
      if (ascii.includes('jumb') || ascii.includes('c2pa') || ascii.includes('JP')) {
        hasC2paSegment = true;
        c2paRawBytes.push(data);
      }
    } else if (marker === 0xFE) {
      comments.push(textDecoderUtf8.decode(data));
    }

    offset = dataEnd;
  }

  return { segments, comments, xmpStrings, exifBytes, hasC2paSegment, c2paRawBytes };
}

function parseWebpChunks(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let exifBytes = null;
  let xmpStrings = [];
  let hasC2paChunk = false;
  let c2paRawBytes = [];

  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const fourcc = textDecoderLatin1.decode(bytes.subarray(offset, offset + 4));
    const size = readUint32(view, offset + 4, true);
    const dataStart = offset + 8;
    const dataEnd = Math.min(bytes.length, dataStart + size);
    const data = bytes.subarray(dataStart, dataEnd);
    chunks.push({ type: fourcc, length: size });

    if (fourcc === 'EXIF') {
      const prefix6 = textDecoderLatin1.decode(data.subarray(0, 6));
      exifBytes = prefix6 === 'Exif\0\0' ? data.subarray(6) : data;
    } else if (fourcc === 'XMP ') {
      xmpStrings.push(textDecoderUtf8.decode(data));
    } else if (fourcc === 'C2PA' || fourcc === 'JUMB') {
      hasC2paChunk = true;
      c2paRawBytes.push(data);
    }

    offset = dataStart + size + (size % 2);
  }
  return { chunks, exifBytes, xmpStrings, hasC2paChunk, c2paRawBytes };
}

function parseExifTiff(exifBytes) {
  if (!exifBytes || exifBytes.length < 14) return null;
  const view = new DataView(exifBytes.buffer, exifBytes.byteOffset, exifBytes.byteLength);
  const byteOrder = textDecoderLatin1.decode(exifBytes.subarray(0, 2));
  const littleEndian = byteOrder === 'II';
  if (!littleEndian && byteOrder !== 'MM') return null;

  const magic = readUint16(view, 2, littleEndian);
  if (magic !== 42) return null;

  const ifd0Offset = readUint32(view, 4, littleEndian);
  const result = {};

  const TAG_NAMES = {
    0x010F: 'Make',
    0x0110: 'Model',
    0x0131: 'Software',
    0x0132: 'DateTime',
    0x013B: 'Artist',
    0x010E: 'ImageDescription',
    0x8298: 'Copyright',
    0x8769: 'ExifIFDPointer',
    0x8825: 'GPSInfoIFDPointer',
    0x829A: 'ExposureTime',
    0x829D: 'FNumber',
    0x8827: 'ISO',
    0x9003: 'DateTimeOriginal',
    0x920A: 'FocalLength',
    0xA434: 'LensModel',
  };

  function readIfd(offset) {
    if (offset + 2 > exifBytes.length) return;
    const count = readUint16(view, offset, littleEndian);
    let ptr = offset + 2;
    for (let i = 0; i < count; i++) {
      if (ptr + 12 > exifBytes.length) break;
      const tag = readUint16(view, ptr, littleEndian);
      const type = readUint16(view, ptr + 2, littleEndian);
      const num = readUint32(view, ptr + 4, littleEndian);
      const valOffsetField = ptr + 8;
      const tagName = TAG_NAMES[tag];

      if (tagName) {
        if (type === 2) { // ASCII
          const strOffset = num <= 4 ? valOffsetField : readUint32(view, valOffsetField, littleEndian);
          if (strOffset + num <= exifBytes.length) {
            const raw = textDecoderLatin1.decode(exifBytes.subarray(strOffset, strOffset + num));
            result[tagName] = raw.replace(/\0+$/, '').trim();
          }
        } else if (type === 3 && num === 1) { // SHORT
          result[tagName] = readUint16(view, valOffsetField, littleEndian);
        } else if (type === 4 && num === 1) { // LONG
          result[tagName] = readUint32(view, valOffsetField, littleEndian);
        } else if (type === 5 && num === 1) { // RATIONAL
          const ratOffset = readUint32(view, valOffsetField, littleEndian);
          if (ratOffset + 8 <= exifBytes.length) {
            const n = readUint32(view, ratOffset, littleEndian);
            const d = readUint32(view, ratOffset + 4, littleEndian);
            if (d !== 0) {
              result[tagName] = tagName === 'ExposureTime' && n < d
                ? `1/${Math.round(d / n)}s`
                : Number((n / d).toFixed(2));
            }
          }
        }
      }
      ptr += 12;
    }
  }

  readIfd(ifd0Offset);
  if (typeof result.ExifIFDPointer === 'number') {
    readIfd(result.ExifIFDPointer);
    delete result.ExifIFDPointer;
  }
  if (typeof result.GPSInfoIFDPointer === 'number') {
    result.HasGPS = true;
    delete result.GPSInfoIFDPointer;
  }

  return Object.keys(result).length > 0 ? result : null;
}

function scanBinaryForC2paAndXmp(bytes) {
  // 将整张图片中可打印 ASCII 扫描（限制前 4MB 或头尾扫描以保速度）
  const maxScan = 3 * 1024 * 1024;
  let asciiText = '';
  if (bytes.length <= maxScan) {
    asciiText = textDecoderLatin1.decode(bytes);
  } else {
    asciiText = textDecoderLatin1.decode(bytes.subarray(0, 1.5 * 1024 * 1024)) +
      '\n' +
      textDecoderLatin1.decode(bytes.subarray(bytes.length - 1.5 * 1024 * 1024));
  }

  const c2paHits = [];
  if (asciiText.includes('c2pa') && (asciiText.includes('jumb') || asciiText.includes('c2ma') || asciiText.includes('c2as') || asciiText.includes('c2pa.actions'))) {
    c2paHits.push('JUMBF / C2PA 凭证结构');
  }

  // 提取 C2PA 常见声明与签发者
  const c2paActions = [];
  const actionMatches = asciiText.match(/c2pa\.[a-z_]+/g);
  if (actionMatches) {
    for (const m of new Set(actionMatches)) {
      if (m.length <= 40) c2paActions.push(m);
    }
  }

  // 提取 XMP 块
  const xmpBlocks = [];
  const xmpRegex = /<x:xmpmeta[\s\S]*?<\/x:xmpmeta>/gi;
  let match;
  while ((match = xmpRegex.exec(asciiText)) !== null) {
    xmpBlocks.push(match[0]);
  }

  // 提取 IPTC DigitalSourceType
  const iptcSources = [];
  for (const t of IPTC_AI_TYPES) {
    if (asciiText.includes(t)) {
      iptcSources.push(t);
    }
  }

  // 提取 C2PA claim_generator / issuer 线索
  const c2paGenerators = [];
  const genMatch = asciiText.match(/claim_generator[^\x20-\x7E]{0,6}([\x20-\x7E]{3,80})/i);
  if (genMatch && genMatch[1]) {
    c2paGenerators.push(genMatch[1].trim());
  }

  return {
    c2paHits,
    c2paActions: c2paActions.slice(0, 12),
    c2paGenerators,
    xmpBlocks,
    iptcSources,
  };
}

function parseXmpFields(xmpStrings) {
  const fields = {};
  const joined = xmpStrings.join('\n');
  if (!joined) return fields;

  const patterns = [
    ['CreatorTool', /xmp:CreatorTool[=">\s]+([^<"]+)/i],
    ['DigitalSourceType', /DigitalSourceType[=">\s]+([^<"]+)/i],
    ['Software', /tiff:Software[=">\s]+([^<"]+)/i],
    ['Credit', /photoshop:Credit[=">\s]+([^<"]+)/i],
    ['Description', /<dc:description>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i],
    ['Creator', /<dc:creator>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i],
  ];

  for (const [key, regex] of patterns) {
    const m = joined.match(regex);
    if (m && m[1]) {
      fields[key] = m[1].trim();
    }
  }
  return fields;
}

export async function analyzeMetadata(arrayBuffer, fileName = '') {
  const bytes = new Uint8Array(arrayBuffer);
  const format = detectFormat(bytes);

  let pngData = null;
  let jpegData = null;
  let webpData = null;
  let exifBytes = null;
  let hasC2paContainer = false;
  const xmpStrings = [];
  const textEntries = {};

  if (format === 'PNG') {
    pngData = await parsePngChunks(bytes);
    exifBytes = pngData.exifBytes;
    hasC2paContainer = pngData.hasC2paChunk;
    Object.assign(textEntries, pngData.textChunks);
    for (const [k, v] of Object.entries(pngData.textChunks)) {
      if (k.toLowerCase().includes('xmp') || (typeof v === 'string' && v.includes('<x:xmpmeta'))) {
        xmpStrings.push(v);
      }
    }
  } else if (format === 'JPEG') {
    jpegData = parseJpegSegments(bytes);
    exifBytes = jpegData.exifBytes;
    hasC2paContainer = jpegData.hasC2paSegment;
    xmpStrings.push(...jpegData.xmpStrings);
    jpegData.comments.forEach((c, idx) => {
      textEntries[`JPEG_COM_${idx}`] = c;
    });
  } else if (format === 'WEBP') {
    webpData = parseWebpChunks(bytes);
    exifBytes = webpData.exifBytes;
    hasC2paContainer = webpData.hasC2paChunk;
    xmpStrings.push(...webpData.xmpStrings);
  }

  const exif = parseExifTiff(exifBytes);
  const binaryScan = scanBinaryForC2paAndXmp(bytes);
  for (const blk of binaryScan.xmpBlocks) {
    if (!xmpStrings.includes(blk)) xmpStrings.push(blk);
  }

  const xmpFields = parseXmpFields(xmpStrings);
  const hasC2PA = hasC2paContainer || binaryScan.c2paHits.length > 0 || binaryScan.c2paActions.length > 0;

  // 汇总所有文本用于匹配 AI 工具指纹
  const searchableCorpus = [
    ...Object.entries(textEntries).map(([k, v]) => `${k}: ${v}`),
    ...xmpStrings,
    exif ? JSON.stringify(exif) : '',
    ...binaryScan.c2paGenerators,
    ...binaryScan.c2paActions,
  ].join('\n');

  const detectedAiTools = [];
  for (const sig of AI_TOOL_SIGNATURES) {
    if (sig.pattern.test(searchableCorpus)) {
      detectedAiTools.push(sig.name);
    }
  }

  // 检查文件名中是否也有典型 AI 生成前缀（仅作弱参考，不作确定水印）
  let fileNameHint = null;
  if (/(^|[_-])(midjourney|dalle|dall-e|comfyui|sdxl|stable[_-]?diffusion|gemini_generated|chatgpt_image)/i.test(fileName)) {
    fileNameHint = '文件名包含常见 AI 生成工具命名特征（仅作辅助参考）';
  }

  // 判断是否存在真实相机硬件 EXIF
  const hasCameraExif = Boolean(
    exif && (exif.Make || exif.Model) && (exif.ExposureTime || exif.FNumber || exif.ISO || exif.FocalLength || exif.LensModel)
  );

  // 是否包含明确的 IPTC/C2PA AI 声明
  const hasExplicitAiDeclaration =
    binaryScan.iptcSources.some((s) => s.toLowerCase().includes('algorithmic')) ||
    (xmpFields.DigitalSourceType && /algorithmic/i.test(xmpFields.DigitalSourceType));

  return {
    format,
    fileSize: bytes.length,
    hasC2PA,
    c2paDetails: {
      containerFound: hasC2paContainer,
      hits: binaryScan.c2paHits,
      actions: binaryScan.c2paActions,
      generators: binaryScan.c2paGenerators,
    },
    iptcSources: binaryScan.iptcSources,
    hasExplicitAiDeclaration,
    detectedAiTools,
    textEntries,
    xmpFields,
    exif,
    hasCameraExif,
    fileNameHint,
    chunkSummary: pngData
      ? pngData.chunks.map((c) => `${c.type}(${c.length}B)`)
      : jpegData
        ? jpegData.segments.map((s) => `${s.marker}(${s.length}B)`)
        : webpData
          ? webpData.chunks.map((c) => `${c.type}(${c.length}B)`)
          : [],
  };
}
