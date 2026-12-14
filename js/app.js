import { analyzeMetadata } from './metadata.js';
import { analyzeImageForensics, fuseVisionResult } from './forensics.js';
import { generateDemoAiFile, generateDemoNaturalFile } from './demo.js';
import { cleanImageWatermark } from './cleaner.js';
import { runVisionDetection } from './visionModel.js';

const el = {
  uploadSection: document.getElementById('uploadSection'),
  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  btnPickFile: document.getElementById('btnPickFile'),
  btnDemoAI: document.getElementById('btnDemoAI'),
  btnDemoNatural: document.getElementById('btnDemoNatural'),
  loadingSection: document.getElementById('loadingSection'),
  loadingTitle: document.getElementById('loadingTitle'),
  loadingStep: document.getElementById('loadingStep'),
  resultsSection: document.getElementById('resultsSection'),
  btnExportReport: document.getElementById('btnExportReport'),
  btnExportCsv: document.getElementById('btnExportCsv'),
  btnReset: document.getElementById('btnReset'),
  btnCopyMeta: document.getElementById('btnCopyMeta'),

  batchCard: document.getElementById('batchCard'),
  batchCount: document.getElementById('batchCount'),
  batchSummaryLine: document.getElementById('batchSummaryLine'),
  batchList: document.getElementById('batchList'),
  btnAddMore: document.getElementById('btnAddMore'),
  btnBatchVision: document.getElementById('btnBatchVision'),
  btnClearBatch: document.getElementById('btnClearBatch'),

  watermarkBadge: document.getElementById('watermarkBadge'),
  watermarkHeadline: document.getElementById('watermarkHeadline'),
  watermarkSummary: document.getElementById('watermarkSummary'),
  watermarkTags: document.getElementById('watermarkTags'),

  aiScoreRing: document.getElementById('aiScoreRing'),
  aiScoreValue: document.getElementById('aiScoreValue'),
  aiHeadline: document.getElementById('aiHeadline'),
  aiConfidence: document.getElementById('aiConfidence'),
  aiSummary: document.getElementById('aiSummary'),

  visionModelSelect: document.getElementById('visionModelSelect'),
  chkHfMirror: document.getElementById('chkHfMirror'),
  btnRunVision: document.getElementById('btnRunVision'),
  visionProgressWrap: document.getElementById('visionProgressWrap'),
  visionProgressText: document.getElementById('visionProgressText'),
  visionProgressPct: document.getElementById('visionProgressPct'),
  visionProgressBar: document.getElementById('visionProgressBar'),
  visionResultBox: document.getElementById('visionResultBox'),
  vbarAiFill: document.getElementById('vbarAiFill'),
  vbarAiText: document.getElementById('vbarAiText'),
  vbarRealFill: document.getElementById('vbarRealFill'),
  vbarRealText: document.getElementById('vbarRealText'),
  visionResultNote: document.getElementById('visionResultNote'),

  btnCopySynthIdPrompt: document.getElementById('btnCopySynthIdPrompt'),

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

const SYNTHID_PROMPT = '请使用 Google SynthID 检测这张图片是否由 Google AI / Gemini 生成或编辑，并告诉我检测结果。';

// 批量队列状态：每一项为 { id, file, thumbUrl, meta, forensics, baseVerdict, verdict, vision, cleaned, report }
let queue = [];
let activeId = null;
let activeView = 'original';
let isVisionRunning = false;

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

function getActiveItem() {
  return queue.find((item) => item.id === activeId) || null;
}

function buildSerializableReport(item) {
  return {
    analyzedAt: new Date().toISOString(),
    file: {
      name: item.file.name,
      type: item.file.type,
      size: item.file.size,
      dimensions: item.forensics.dimensions,
    },
    verdict: {
      watermark: item.verdict.watermarkResult,
      aiLikelihood: item.verdict.aiResult,
    },
    visionModel: item.vision || null,
    metadata: item.meta,
    forensics: {
      stealth: item.forensics.stealth,
      lsbStats: item.forensics.lsbStats,
      fftStats: item.forensics.fftStats,
      noiseStats: item.forensics.noiseStats,
      elaStats: item.forensics.elaStats,
    },
  };
}

function renderVisual(viewKey) {
  const item = getActiveItem();
  if (!item) return;
  activeView = viewKey;

  document.querySelectorAll('.view-tabs .tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewKey);
  });
  el.viewCaption.textContent = VIEW_CAPTIONS[viewKey] || '';

  const canvas = el.previewCanvas;
  const ctx = canvas.getContext('2d');
  const visuals = item.forensics.visuals;

  if (viewKey === 'original') {
    const src = visuals.originalCanvas;
    canvas.width = src.width;
    canvas.height = src.height;
    ctx.drawImage(src, 0, 0);
  } else {
    const imgMap = {
      fft: visuals.fftImage,
      ela: visuals.elaImage,
      lsb: visuals.lsbImage,
      noise: visuals.noiseImage,
    };
    const imgData = imgMap[viewKey];
    if (!imgData) return;
    canvas.width = imgData.width;
    canvas.height = imgData.height;
    ctx.putImageData(imgData, 0, 0);
  }
}

function renderBatchQueue() {
  el.batchCount.textContent = String(queue.length);
  const wmCount = queue.filter((q) => q.verdict.watermarkResult.level === 'danger').length;
  const highAiCount = queue.filter((q) => q.verdict.aiResult.score >= 75).length;
  el.batchSummaryLine.textContent = `已分析 ${queue.length} 张图片 · 检出明确水印 ${wmCount} 张 · 高 AI 概率 (≥75%) ${highAiCount} 张`;

  el.batchList.innerHTML = '';
  for (const item of queue) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `batch-item${item.id === activeId ? ' active' : ''}`;
    btn.innerHTML = `
      <img class="batch-thumb" alt="" />
      <div class="batch-meta">
        <div class="batch-name"></div>
        <div class="batch-sub">
          <span class="status-chip ${badgeClass(item.verdict.watermarkResult.level)}"></span>
          <span class="batch-score"></span>
        </div>
      </div>
    `;
    btn.querySelector('.batch-thumb').src = item.thumbUrl;
    btn.querySelector('.batch-name').textContent = item.file.name;
    btn.querySelector('.status-chip').textContent = item.verdict.watermarkResult.badge;
    const visionTag = item.vision ? ` · 视觉${Math.round(item.vision.aiProbability)}%` : '';
    btn.querySelector('.batch-score').textContent = `AI ${item.verdict.aiResult.score}%${visionTag}`;
    btn.addEventListener('click', () => {
      activeId = item.id;
      renderBatchQueue();
      renderActiveItem();
    });
    el.batchList.appendChild(btn);
  }
}

function renderActiveItem() {
  const item = getActiveItem();
  if (!item) return;

  const { file, meta, forensics, verdict, vision, cleaned } = item;
  const { watermarkResult, aiResult, checks } = verdict;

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

  // Vision Result Box
  if (vision) {
    el.visionResultBox.classList.remove('hidden');
    el.vbarAiFill.style.width = `${vision.aiProbability}%`;
    el.vbarAiText.textContent = `${vision.aiProbability}%`;
    el.vbarRealFill.style.width = `${vision.realProbability}%`;
    el.vbarRealText.textContent = `${vision.realProbability}%`;
    el.visionResultNote.textContent = `已使用本地模型 ${vision.modelName} 完成视觉推理，综合评分已自动融合更新。`;
  } else {
    el.visionResultBox.classList.add('hidden');
  }

  // Cleaned Box
  if (cleaned) {
    el.cleanSummaryText.textContent = `${cleaned.fileName}（原始 ${formatBytes(cleaned.originalSize)} → 净化后 ${formatBytes(cleaned.cleanedSize)}）`;
    el.cleanActionsList.innerHTML = '';
    for (const act of cleaned.actionsTaken) {
      const li = document.createElement('li');
      li.textContent = act;
      el.cleanActionsList.appendChild(li);
    }
    el.cleanResultBox.classList.remove('hidden');
  } else {
    el.cleanResultBox.classList.add('hidden');
  }

  // File Meta Line
  el.fileMetaLine.textContent = `${file.name} · ${meta.format} · ${forensics.dimensions.width} × ${forensics.dimensions.height} · ${formatBytes(meta.fileSize)}`;

  // Checks List
  el.checksList.innerHTML = '';
  for (const chk of checks) {
    const div = document.createElement('div');
    div.className = 'check-item';
    div.innerHTML = `
      <div class="check-top">
        <span class="check-title"></span>
        <span class="status-chip ${badgeClass(chk.status)}"></span>
      </div>
      <p class="check-detail"></p>
    `;
    div.querySelector('.check-title').textContent = chk.title;
    div.querySelector('.status-chip').textContent = chk.statusLabel;
    div.querySelector('.check-detail').textContent = chk.detail;
    el.checksList.appendChild(div);
  }

  // Metadata Highlights
  const highlights = [];
  highlights.push(['文件格式 / 大小', `${meta.format} / ${formatBytes(meta.fileSize)}`]);
  highlights.push(['C2PA 内容凭证', meta.hasC2PA ? '已检测到' : '未检测到']);
  highlights.push(['IPTC AI 声明', meta.iptcSources.length ? meta.iptcSources.join(', ') : '无']);
  highlights.push(['识别到的 AI 工具', meta.detectedAiTools.length ? meta.detectedAiTools.join(', ') : '无']);
  highlights.push(['Stealth 隐写水印', forensics.stealth.detected ? forensics.stealth.type : '未检测到']);
  if (vision) {
    highlights.push(['本地视觉模型判定', `${vision.aiProbability}% AI / ${vision.realProbability}% 真实`]);
  }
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

  item.report = buildSerializableReport(item);
  el.rawMetadataPre.textContent = JSON.stringify(item.report, null, 2);

  renderVisual(activeView);
}

async function analyzeSingleFile(file, index, total) {
  el.loadingTitle.textContent = total > 1
    ? `正在批量分析图片 (${index + 1} / ${total})：${file.name}`
    : `正在深度解析：${file.name}`;
  el.loadingStep.textContent = '解析二进制文件头、C2PA、XMP、PNG 文本块与 EXIF...';

  const buffer = await file.arrayBuffer();
  const meta = await analyzeMetadata(buffer, file.name);
  const forensics = await analyzeImageForensics(file, meta, (step) => {
    el.loadingStep.textContent = step;
  });

  const thumbUrl = URL.createObjectURL(file);
  const item = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    file,
    thumbUrl,
    meta,
    forensics,
    baseVerdict: forensics.verdict,
    verdict: forensics.verdict,
    vision: null,
    cleaned: null,
    report: null,
  };
  item.report = buildSerializableReport(item);
  return item;
}

async function processFiles(fileList, { append = false } = {}) {
  const files = Array.from(fileList || []).filter((f) => f && f.type.startsWith('image/'));
  if (files.length === 0) {
    alert('请选择有效的图片文件（PNG / JPEG / WebP 等）。');
    return;
  }

  el.uploadSection.classList.add('hidden');
  el.resultsSection.classList.add('hidden');
  el.loadingSection.classList.remove('hidden');

  if (!append) {
    queue.forEach((q) => URL.revokeObjectURL(q.thumbUrl));
    queue = [];
    activeId = null;
  }

  try {
    let firstAddedId = null;
    for (let i = 0; i < files.length; i++) {
      const item = await analyzeSingleFile(files[i], i, files.length);
      queue.push(item);
      if (!firstAddedId) firstAddedId = item.id;
    }

    activeId = append ? (firstAddedId || activeId) : queue[0].id;
    activeView = 'original';

    el.loadingSection.classList.add('hidden');
    el.resultsSection.classList.remove('hidden');
    el.btnExportReport.classList.remove('hidden');
    el.btnExportCsv.classList.remove('hidden');

    renderBatchQueue();
    renderActiveItem();
  } catch (err) {
    console.error(err);
    el.loadingSection.classList.add('hidden');
    if (queue.length > 0) {
      el.resultsSection.classList.remove('hidden');
    } else {
      el.uploadSection.classList.remove('hidden');
    }
    alert(`解析图片失败：${err.message || err}`);
  }
}

async function runVisionForItems(items) {
  if (isVisionRunning || items.length === 0) return;
  isVisionRunning = true;
  el.btnRunVision.disabled = true;
  el.btnBatchVision.disabled = true;
  el.visionProgressWrap.classList.remove('hidden');

  const modelKey = el.visionModelSelect.value;
  const useMirror = el.chkHfMirror.checked;

  try {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const prefix = items.length > 1 ? `[${i + 1}/${items.length} ${item.file.name}] ` : '';
      const vision = await runVisionDetection(item.file, modelKey, {
        useMirror,
        onProgress: (p) => {
          const pct = typeof p.progress === 'number' ? p.progress : 100;
          el.visionProgressText.textContent = `${prefix}${p.message || '处理中...'}`;
          el.visionProgressPct.textContent = `${pct}%`;
          el.visionProgressBar.style.width = `${pct}%`;
        },
      });

      item.vision = vision;
      item.verdict = fuseVisionResult(item.baseVerdict, item.meta, vision);
      item.report = buildSerializableReport(item);
      renderBatchQueue();
      if (item.id === activeId) {
        renderActiveItem();
      }
    }
    el.visionProgressWrap.classList.add('hidden');
  } catch (err) {
    console.error(err);
    el.visionProgressText.textContent = `模型加载或推理失败：${err.message || err}（如国内网络访问超时，请勾选“使用国内镜像 hf-mirror”重试）`;
    el.visionProgressPct.textContent = '失败';
  } finally {
    isVisionRunning = false;
    el.btnRunVision.disabled = false;
    el.btnBatchVision.disabled = false;
  }
}

// === Event Listeners ===
let appendModeOnPick = false;

el.btnPickFile.addEventListener('click', (e) => {
  e.stopPropagation();
  appendModeOnPick = false;
  el.fileInput.click();
});

el.btnAddMore.addEventListener('click', () => {
  appendModeOnPick = true;
  el.fileInput.click();
});

el.dropZone.addEventListener('click', () => {
  appendModeOnPick = false;
  el.fileInput.click();
});

el.dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    appendModeOnPick = false;
    el.fileInput.click();
  }
});

el.fileInput.addEventListener('change', () => {
  if (el.fileInput.files && el.fileInput.files.length > 0) {
    processFiles(el.fileInput.files, { append: appendModeOnPick && queue.length > 0 });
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
  const files = e.dataTransfer?.files;
  if (files && files.length > 0) processFiles(files, { append: false });
});

window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  const pastedFiles = [];
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const f = item.getAsFile();
      if (f) pastedFiles.push(f);
    }
  }
  if (pastedFiles.length > 0) {
    processFiles(pastedFiles, { append: queue.length > 0 && !el.resultsSection.classList.contains('hidden') });
  }
});

el.btnDemoAI.addEventListener('click', async (e) => {
  e.stopPropagation();
  const file = await generateDemoAiFile();
  processFiles([file], { append: false });
});

el.btnDemoNatural.addEventListener('click', async (e) => {
  e.stopPropagation();
  const file = await generateDemoNaturalFile();
  processFiles([file], { append: false });
});

document.querySelectorAll('.view-tabs .tab').forEach((btn) => {
  btn.addEventListener('click', () => renderVisual(btn.dataset.view));
});

el.btnReset.addEventListener('click', () => {
  el.resultsSection.classList.add('hidden');
  el.uploadSection.classList.remove('hidden');
});

el.btnClearBatch.addEventListener('click', () => {
  queue.forEach((q) => URL.revokeObjectURL(q.thumbUrl));
  queue = [];
  activeId = null;
  el.resultsSection.classList.add('hidden');
  el.btnExportReport.classList.add('hidden');
  el.btnExportCsv.classList.add('hidden');
  el.uploadSection.classList.remove('hidden');
});

el.btnRunVision.addEventListener('click', () => {
  const item = getActiveItem();
  if (item) runVisionForItems([item]);
});

el.btnBatchVision.addEventListener('click', () => {
  if (queue.length > 0) runVisionForItems(queue);
});

el.btnCopySynthIdPrompt.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(SYNTHID_PROMPT);
    const old = el.btnCopySynthIdPrompt.textContent;
    el.btnCopySynthIdPrompt.textContent = '已复制提问词 ✓';
    setTimeout(() => (el.btnCopySynthIdPrompt.textContent = old), 1800);
  } catch {
    prompt('请复制以下提问词粘贴到 Gemini：', SYNTHID_PROMPT);
  }
});

el.btnCleanWatermark.addEventListener('click', async () => {
  const item = getActiveItem();
  if (!item) return;
  const oldText = el.btnCleanWatermark.textContent;
  el.btnCleanWatermark.disabled = true;
  el.btnCleanWatermark.textContent = '正在净化...';

  try {
    const mode = el.cleanModeSelect.value;
    item.cleaned = await cleanImageWatermark(item.file, { mode, clearRgbLsb: true });
    renderActiveItem();
  } catch (err) {
    console.error(err);
    alert(`净化失败：${err.message || err}`);
  } finally {
    el.btnCleanWatermark.disabled = false;
    el.btnCleanWatermark.textContent = oldText;
  }
});

el.btnDownloadCleaned.addEventListener('click', () => {
  const item = getActiveItem();
  if (!item || !item.cleaned) return;
  const url = URL.createObjectURL(item.cleaned.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = item.cleaned.fileName;
  a.click();
  URL.revokeObjectURL(url);
});

el.btnRecheckCleaned.addEventListener('click', () => {
  const item = getActiveItem();
  if (!item || !item.cleaned) return;
  processFiles([item.cleaned.file], { append: true });
});

el.btnExportReport.addEventListener('click', () => {
  if (queue.length === 0) return;
  const payload = queue.length === 1 ? queue[0].report : queue.map((q) => q.report);
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `verilens-report-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

el.btnExportCsv.addEventListener('click', () => {
  if (queue.length === 0) return;
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = ['文件名', '格式', '尺寸', '大小(B)', '水印状态', 'C2PA', 'IPTC AI声明', 'Stealth隐写', 'AI工具指纹', '本地视觉模型AI概率(%)', '综合AI评分(%)', '综合结论'];
  const rows = queue.map((q) => [
    q.file.name,
    q.meta.format,
    `${q.forensics.dimensions.width}x${q.forensics.dimensions.height}`,
    q.file.size,
    q.verdict.watermarkResult.badge,
    q.meta.hasC2PA ? '是' : '否',
    q.meta.iptcSources.join('; '),
    q.forensics.stealth.detected ? q.forensics.stealth.type : '无',
    q.meta.detectedAiTools.join('; '),
    q.vision ? q.vision.aiProbability : '未运行',
    q.verdict.aiResult.score,
    q.verdict.aiResult.headline,
  ].map(esc).join(','));

  const csvContent = '\uFEFF' + [header.map(esc).join(','), ...rows].join('\r\n');
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `verilens-batch-${Date.now()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
});

el.btnCopyMeta.addEventListener('click', async () => {
  const item = getActiveItem();
  if (!item || !item.report) return;
  try {
    await navigator.clipboard.writeText(JSON.stringify(item.report, null, 2));
    const old = el.btnCopyMeta.textContent;
    el.btnCopyMeta.textContent = '已复制 ✓';
    setTimeout(() => (el.btnCopyMeta.textContent = old), 1600);
  } catch {
    alert('复制失败，请手动展开下方 JSON 复制。');
  }
});
