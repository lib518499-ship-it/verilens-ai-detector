import { analyzeMetadata } from './metadata.js';
import { analyzeImageForensics } from './forensics.js';
import { generateDemoAiFile, generateDemoNaturalFile } from './demo.js';
import { cleanImageWatermark } from './cleaner.js';

const el = {
  uploadSection: document.getElementById('uploadSection'),
  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  btnPickFile: document.getElementById('btnPickFile'),
  btnDemoAI: document.getElementById('btnDemoAI'),
  btnDemoNatural: document.getElementById('btnDemoNatural'),
  loadingSection: document.getElementById('loadingSection'),
  loadingStep: document.getElementById('loadingStep'),
  resultsSection: document.getElementById('resultsSection'),
  btnExportReport: document.getElementById('btnExportReport'),
  btnReset: document.getElementById('btnReset'),
  btnCopyMeta: document.getElementById('btnCopyMeta'),

  watermarkBadge: document.getElementById('watermarkBadge'),
  watermarkHeadline: document.getElementById('watermarkHeadline'),
  watermarkSummary: document.getElementById('watermarkSummary'),
  watermarkTags: document.getElementById('watermarkTags'),

  aiScoreRing: document.getElementById('aiScoreRing'),
  aiScoreValue: document.getElementById('aiScoreValue'),
  aiHeadline: document.getElementById('aiHeadline'),
  aiConfidence: document.getElementById('aiConfidence'),
  aiSummary: document.getElementById('aiSummary'),

  fileMetaLine: document.getElementById('fileMetaLine'),
  previewCanvas: document.getElementById('previewCanvas'),
  viewCaption: document.getElementById('viewCaption'),
  checksList: document.getElementById('checksList'),
  metadataHighlights: document.getElementById('metadataHighlights'),
  rawMetadataPre: document.getElementById('rawMetadataPre'),

  cleanModeSelect: document.getElementById('cleanModeSelect'),
  btnCleanWatermark: document.getElementById('btnCleanWatermark'),
  cleanResultBox: document.getElementById('cleanResultBox'),
  cleanSummaryText: document.getElementById('cleanSummaryText'),
  cleanActionsList: document.getElementById('cleanActionsList'),
  btnDownloadCleaned: document.getElementById('btnDownloadCleaned'),
  btnRecheckCleaned: document.getElementById('btnRecheckCleaned'),
};

const VIEW_CAPTIONS = {
  original: '原始上传图像预览。',
  fft: '2D FFT 对数功率谱：中心为低频，四周为高频。若中高频区域出现规律对称亮斑或网格线，常对应频域水印或生成模型上采样伪影。',
  ela: 'ELA（误差级别分析）热力图：若画面大部分暗淡但某局部异常明亮，可能存在 AI 局部重绘（Inpainting）或二次合成痕迹。',
  lsb: 'RGB 通道最低有效位（Bit 0）位平面：自然图像通常呈现均匀雪花噪点；若出现块状条纹、文字或明显边界，可能藏有隐写水印。',
  noise: '高频噪声残差图：通过高通滤波提取传感器/生成噪声分布，用于观察画面是否存在过度平滑或区域噪声不一致。',
};

let currentFile = null;
let currentCleaned = null;
let currentReport = null;
let currentVisuals = null;
let activeView = 'original';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function badgeClass(level) {
  if (level === 'danger' || level === 'detected') return 'badge-danger';
  if (level === 'warn') return 'badge-warn';
  if (level === 'ok') return 'badge-ok';
  return 'badge-neutral';
}

function ringColor(level) {
  if (level === 'danger') return '#f43f5e';
  if (level === 'warn') return '#f59e0b';
  if (level === 'ok') return '#10b981';
  return '#38bdf8';
}

function renderVisual(viewKey) {
  if (!currentVisuals) return;
  activeView = viewKey;

  document.querySelectorAll('.view-tabs .tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewKey);
  });
  el.viewCaption.textContent = VIEW_CAPTIONS[viewKey] || '';

  const canvas = el.previewCanvas;
  const ctx = canvas.getContext('2d');

  if (viewKey === 'original') {
    const src = currentVisuals.originalCanvas;
    canvas.width = src.width;
    canvas.height = src.height;
    ctx.drawImage(src, 0, 0);
  } else {
    const imgMap = {
      fft: currentVisuals.fftImage,
      ela: currentVisuals.elaImage,
      lsb: currentVisuals.lsbImage,
      noise: currentVisuals.noiseImage,
    };
    const imgData = imgMap[viewKey];
    if (!imgData) return;
    canvas.width = imgData.width;
    canvas.height = imgData.height;
    ctx.putImageData(imgData, 0, 0);
  }
}

function renderReport(file, meta, forensics) {
  const { watermarkResult, aiResult, checks } = forensics.verdict;

  // Watermark Card
  el.watermarkBadge.textContent = watermarkResult.badge;
  el.watermarkBadge.className = `verdict-badge ${badgeClass(watermarkResult.level)}`;
  el.watermarkHeadline.textContent = watermarkResult.headline;
  el.watermarkSummary.textContent = watermarkResult.summary;
  el.watermarkTags.innerHTML = '';
  for (const t of watermarkResult.tags) {
    const li = document.createElement('li');
    li.textContent = t;
    el.watermarkTags.appendChild(li);
  }

  // AI Card
  el.aiScoreValue.textContent = `${aiResult.score}%`;
  el.aiScoreRing.style.setProperty('--ring-pct', `${aiResult.score}%`);
  el.aiScoreRing.style.setProperty('--ring-color', ringColor(aiResult.level));
  el.aiHeadline.textContent = aiResult.headline;
  el.aiConfidence.textContent = aiResult.confidence;
  el.aiSummary.textContent = aiResult.summary;

  // File Meta Line
  el.fileMetaLine.textContent = `${file.name} · ${meta.format} · ${forensics.dimensions.width} × ${forensics.dimensions.height} · ${formatBytes(meta.fileSize)}`;

  // Checks List
  el.checksList.innerHTML = '';
  for (const item of checks) {
    const div = document.createElement('div');
    div.className = 'check-item';
    div.innerHTML = `
      <div class="check-top">
        <span class="check-title"></span>
        <span class="status-chip ${badgeClass(item.status)}"></span>
      </div>
      <p class="check-detail"></p>
    `;
    div.querySelector('.check-title').textContent = item.title;
    div.querySelector('.status-chip').textContent = item.statusLabel;
    div.querySelector('.check-detail').textContent = item.detail;
    el.checksList.appendChild(div);
  }

  // Metadata Highlights
  const highlights = [];
  highlights.push(['文件格式 / 大小', `${meta.format} / ${formatBytes(meta.fileSize)}`]);
  highlights.push(['C2PA 内容凭证', meta.hasC2PA ? '已检测到' : '未检测到']);
  highlights.push(['IPTC AI 声明', meta.iptcSources.length ? meta.iptcSources.join(', ') : '无']);
  highlights.push(['识别到的 AI 工具', meta.detectedAiTools.length ? meta.detectedAiTools.join(', ') : '无']);
  highlights.push(['Stealth 隐写水印', forensics.stealth.detected ? forensics.stealth.type : '未检测到']);
  if (forensics.stealth.detected && forensics.stealth.payload) {
    highlights.push(['解码的隐写载荷', forensics.stealth.payload.slice(0, 180)]);
  }
  if (meta.exif) {
    const cam = [meta.exif.Make, meta.exif.Model].filter(Boolean).join(' ');
    if (cam) highlights.push(['相机设备 (EXIF)', cam]);
    if (meta.exif.Software) highlights.push(['软件标签 (EXIF)', meta.exif.Software]);
  }
  if (meta.xmpFields.CreatorTool) {
    highlights.push(['XMP CreatorTool', meta.xmpFields.CreatorTool]);
  }
  const textKeys = Object.keys(meta.textEntries);
  if (textKeys.length > 0) {
    highlights.push(['PNG/JPEG 文本块键名', textKeys.join(', ')]);
  }

  el.metadataHighlights.innerHTML = '';
  for (const [k, v] of highlights) {
    const card = document.createElement('div');
    card.className = 'kv-item';
    card.innerHTML = `<div class="kv-key"></div><div class="kv-val"></div>`;
    card.querySelector('.kv-key').textContent = k;
    card.querySelector('.kv-val').textContent = v;
    el.metadataHighlights.appendChild(card);
  }

  // Raw JSON
  const serializableReport = {
    analyzedAt: new Date().toISOString(),
    file: {
      name: file.name,
      type: file.type,
      size: file.size,
      dimensions: forensics.dimensions,
    },
    verdict: {
      watermark: watermarkResult,
      aiLikelihood: aiResult,
    },
    metadata: meta,
    forensics: {
      stealth: forensics.stealth,
      lsbStats: forensics.lsbStats,
      fftStats: forensics.fftStats,
      noiseStats: forensics.noiseStats,
      elaStats: forensics.elaStats,
    },
  };

  currentReport = serializableReport;
  currentVisuals = forensics.visuals;
  el.rawMetadataPre.textContent = JSON.stringify(serializableReport, null, 2);

  renderVisual('original');
}

async function processFile(file) {
  if (!file || !file.type.startsWith('image/')) {
    alert('请选择有效的图片文件（PNG / JPEG / WebP 等）。');
    return;
  }

  currentFile = file;
  currentCleaned = null;
  el.cleanResultBox.classList.add('hidden');
  el.uploadSection.classList.add('hidden');
  el.resultsSection.classList.add('hidden');
  el.btnExportReport.classList.add('hidden');
  el.loadingSection.classList.remove('hidden');

  try {
    el.loadingStep.textContent = '解析二进制文件头、C2PA、XMP、PNG 文本块与 EXIF...';
    const buffer = await file.arrayBuffer();
    const meta = await analyzeMetadata(buffer, file.name);

    const forensics = await analyzeImageForensics(file, meta, (step) => {
      el.loadingStep.textContent = step;
    });

    renderReport(file, meta, forensics);
    el.loadingSection.classList.add('hidden');
    el.resultsSection.classList.remove('hidden');
    el.btnExportReport.classList.remove('hidden');
  } catch (err) {
    console.error(err);
    el.loadingSection.classList.add('hidden');
    el.uploadSection.classList.remove('hidden');
    alert(`解析图片失败：${err.message || err}`);
  }
}

// === Event Listeners ===
el.btnPickFile.addEventListener('click', (e) => {
  e.stopPropagation();
  el.fileInput.click();
});

el.dropZone.addEventListener('click', () => el.fileInput.click());
el.dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    el.fileInput.click();
  }
});

el.fileInput.addEventListener('change', () => {
  if (el.fileInput.files && el.fileInput.files[0]) {
    processFile(el.fileInput.files[0]);
    el.fileInput.value = '';
  }
});

['dragenter', 'dragover'].forEach((evt) => {
  el.dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    el.dropZone.classList.add('drag-over');
  });
});

['dragleave', 'drop'].forEach((evt) => {
  el.dropZone.addEventListener(evt, (e) => {
    e.preventDefault();
    el.dropZone.classList.remove('drag-over');
  });
});

el.dropZone.addEventListener('drop', (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) processFile(file);
});

window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        processFile(file);
        break;
      }
    }
  }
});

el.btnDemoAI.addEventListener('click', async (e) => {
  e.stopPropagation();
  const file = await generateDemoAiFile();
  processFile(file);
});

el.btnDemoNatural.addEventListener('click', async (e) => {
  e.stopPropagation();
  const file = await generateDemoNaturalFile();
  processFile(file);
});

document.querySelectorAll('.view-tabs .tab').forEach((btn) => {
  btn.addEventListener('click', () => renderVisual(btn.dataset.view));
});

el.btnReset.addEventListener('click', () => {
  el.resultsSection.classList.add('hidden');
  el.btnExportReport.classList.add('hidden');
  el.cleanResultBox.classList.add('hidden');
  currentCleaned = null;
  el.uploadSection.classList.remove('hidden');
});

el.btnCleanWatermark.addEventListener('click', async () => {
  if (!currentFile) return;
  const oldText = el.btnCleanWatermark.textContent;
  el.btnCleanWatermark.disabled = true;
  el.btnCleanWatermark.textContent = '正在净化...';

  try {
    const mode = el.cleanModeSelect.value;
    const res = await cleanImageWatermark(currentFile, { mode, clearRgbLsb: true });
    currentCleaned = res;

    el.cleanSummaryText.textContent = `${res.fileName}（原始 ${formatBytes(res.originalSize)} → 净化后 ${formatBytes(res.cleanedSize)}）`;
    el.cleanActionsList.innerHTML = '';
    for (const act of res.actionsTaken) {
      const li = document.createElement('li');
      li.textContent = act;
      el.cleanActionsList.appendChild(li);
    }
    el.cleanResultBox.classList.remove('hidden');
  } catch (err) {
    console.error(err);
    alert(`净化失败：${err.message || err}`);
  } finally {
    el.btnCleanWatermark.disabled = false;
    el.btnCleanWatermark.textContent = oldText;
  }
});

el.btnDownloadCleaned.addEventListener('click', () => {
  if (!currentCleaned) return;
  const url = URL.createObjectURL(currentCleaned.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = currentCleaned.fileName;
  a.click();
  URL.revokeObjectURL(url);
});

el.btnRecheckCleaned.addEventListener('click', () => {
  if (!currentCleaned) return;
  processFile(currentCleaned.file);
});

el.btnExportReport.addEventListener('click', () => {
  if (!currentReport) return;
  const blob = new Blob([JSON.stringify(currentReport, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `verilens-report-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

el.btnCopyMeta.addEventListener('click', async () => {
  if (!currentReport) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(currentReport, null, 2));
    const old = el.btnCopyMeta.textContent;
    el.btnCopyMeta.textContent = '已复制 ✓';
    setTimeout(() => (el.btnCopyMeta.textContent = old), 1600);
  } catch {
    alert('复制失败，请手动展开下方 JSON 复制。');
  }
});
