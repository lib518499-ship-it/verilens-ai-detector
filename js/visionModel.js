/**
 * 浏览器本地开源 AI 视觉检测模型引擎（基于 @huggingface/transformers + ONNX）
 * 专用于无元数据图片、截图、微信/社交平台压缩图的 AI 生成痕迹视觉识别
 */

const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.2';

export const VISION_MODELS = {
  distilled: {
    id: 'onnx-community/ai-image-detect-distilled-ONNX',
    name: '轻量快速模型 (Distilled ViT · ~12M 参数)',
    desc: '体积小、下载快，适合快速筛查截图与压缩图',
    dtype: 'q8',
  },
  smogy: {
    id: 'onnx-community/SMOGY-Ai-images-detector-ONNX',
    name: '高精度视觉模型 (SMOGY · Flux/SDXL/DALL-E 增强)',
    desc: '对现代扩散模型与截图泛化能力更强，首次加载稍慢',
    dtype: 'q8',
  },
};

let transformersMod = null;
const loadedPipelines = new Map(); // cacheKey -> pipeline instance

async function getTransformers() {
  if (!transformersMod) {
    transformersMod = await import(TRANSFORMERS_CDN);
  }
  return transformersMod;
}

/**
 * 判断模型输出标签属于 AI 生成还是真实拍摄
 */
function parseClassifierOutput(results) {
  if (!Array.isArray(results) || results.length === 0) {
    throw new Error('模型未返回有效分类结果');
  }

  let aiScore = null;
  let realScore = null;

  for (const item of results) {
    const lbl = String(item.label || '').toLowerCase();
    const score = Number(item.score || 0);
    if (/(fake|artificial|ai|generated|synthetic|deepfake|diffusion|gan|label_1)/i.test(lbl)) {
      aiScore = aiScore === null ? score : Math.max(aiScore, score);
    } else if (/(real|human|natural|photo|authentic|label_0)/i.test(lbl)) {
      realScore = realScore === null ? score : Math.max(realScore, score);
    }
  }

  if (aiScore === null && realScore !== null) {
    aiScore = 1 - realScore;
  } else if (aiScore === null) {
    // 兜底：取第一项
    aiScore = Number(results[0].score || 0.5);
  }

  if (realScore === null) {
    realScore = 1 - aiScore;
  }

  return {
    aiProbability: Math.round(aiScore * 1000) / 10, // 0 - 100.0
    realProbability: Math.round(realScore * 1000) / 10,
    rawLabels: results.map((r) => ({
      label: r.label,
      score: Number(Number(r.score).toFixed(4)),
    })),
  };
}

export async function ensureVisionModel(modelKey = 'distilled', { useMirror = false, onProgress = () => {} } = {}) {
  const spec = VISION_MODELS[modelKey] || VISION_MODELS.distilled;
  const cacheKey = `${spec.id}::${useMirror ? 'mirror' : 'hf'}`;

  if (loadedPipelines.has(cacheKey)) {
    return { classifier: loadedPipelines.get(cacheKey), spec };
  }

  onProgress({ status: 'init', message: '正在初始化浏览器 ONNX 推理引擎...' });
  const { pipeline, env } = await getTransformers();

  env.allowLocalModels = false;
  env.useBrowserCache = true;
  env.remoteHost = useMirror ? 'https://hf-mirror.com/' : 'https://huggingface.co/';

  const opts = {
    dtype: spec.dtype,
    progress_callback: (info) => {
      if (!info) return;
      if (info.status === 'progress' && typeof info.progress === 'number') {
        onProgress({
          status: 'downloading',
          progress: Math.round(info.progress),
          file: info.file || '',
          message: `正在下载模型权重 ${info.file || ''} (${Math.round(info.progress)}%)`,
        });
      } else if (info.status === 'initiate') {
        onProgress({
          status: 'downloading',
          progress: 0,
          file: info.file || '',
          message: `准备拉取 ${info.file || spec.id}...`,
        });
      } else if (info.status === 'ready') {
        onProgress({ status: 'ready', progress: 100, message: '模型加载完成，正在推理...' });
      }
    },
  };

  let classifier;
  try {
    classifier = await pipeline('image-classification', spec.id, opts);
  } catch (err) {
    // 若 q8 量化文件不存在，自动回退默认精度
    const fallbackOpts = { ...opts };
    delete fallbackOpts.dtype;
    classifier = await pipeline('image-classification', spec.id, fallbackOpts);
  }

  loadedPipelines.set(cacheKey, classifier);
  return { classifier, spec };
}

export async function runVisionDetection(fileOrDataUrl, modelKey = 'distilled', options = {}) {
  const { classifier, spec } = await ensureVisionModel(modelKey, options);
  const { onProgress = () => {} } = options;
  onProgress({ status: 'inferring', progress: 100, message: '正在运行本地神经网络视觉分析...' });

  let inputUrl = fileOrDataUrl;
  let shouldRevoke = false;
  if (fileOrDataUrl instanceof Blob) {
    inputUrl = URL.createObjectURL(fileOrDataUrl);
    shouldRevoke = true;
  }

  try {
    const raw = await classifier(inputUrl);
    const parsed = parseClassifierOutput(raw);
    return {
      modelKey,
      modelId: spec.id,
      modelName: spec.name,
      ...parsed,
    };
  } finally {
    if (shouldRevoke) URL.revokeObjectURL(inputUrl);
  }
}
