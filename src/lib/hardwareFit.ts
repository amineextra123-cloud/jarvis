import type {
  GpuOffloadTier,
  HardwareFitProfile,
  ModelFitAssessment,
} from "../types/jarvis.ts";

const QUANT_BITS_PER_PARAM: Record<string, number> = {
  Q2_K: 3.1,
  Q3_K_M: 3.9,
  Q4_0: 4.5,
  Q4_K_M: 4.85,
  Q5_K_M: 5.7,
  Q6_K: 6.6,
  Q8_0: 8.5,
  F16: 16.0,
  FP16: 16.0,
};

export function inferParamsBillionsFromName(modelName: string): number {
  const match = modelName.match(/(\d+(?:\.\d+)?)\s*[bB](?:\b|[-_])/);
  if (match) {
    const val = Number.parseFloat(match[1]);
    if (Number.isFinite(val) && val > 0.1 && val < 1000) return val;
  }
  const smallMatch = modelName.match(/(\d{3,4})\s*[mM](?:\b|[-_])/);
  if (smallMatch) {
    const val = Number.parseFloat(smallMatch[1]) / 1000;
    if (Number.isFinite(val) && val > 0.05) return val;
  }
  return 7;
}

export function inferQuantFromName(modelName: string): string {
  const m = modelName.match(/(Q[2-8]_[0-9A-Z_]+|F16|FP16|IQ[1-4]_[A-Z]+)/i);
  return m ? m[1].toUpperCase() : "Q4_K_M";
}

export function inferTaskFromModel(idOrName: string, tags: string[] = []): "coding" | "chat" | "reasoning" | "vision" {
  const hay = `${idOrName} ${tags.join(" ")}`.toLowerCase();
  if (/vl|vision|llava|pixtral|multimodal|image-text/.test(hay)) return "vision";
  if (/coder|code|starcoder|codellama|devstral/.test(hay)) return "coding";
  if (/r1|reason|think|qwq|deepseek-r1/.test(hay)) return "reasoning";
  return "chat";
}

export function estimateModelWeightsGb(paramsB: number, quant = "Q4_K_M", fileSizeBytes?: number): number {
  if (fileSizeBytes && fileSizeBytes > 50_000_000) {
    return Number((fileSizeBytes / (1024 ** 3)).toFixed(2));
  }
  const bits = QUANT_BITS_PER_PARAM[quant.toUpperCase()] ?? 4.85;
  return Number(((paramsB * bits) / 8 + 0.18).toFixed(2));
}

export function estimateKvCacheGb(paramsB: number, contextWindow = 8192): number {
  const ctxFactor = Math.max(0.25, contextWindow / 8192);
  const per8k = paramsB <= 3 ? 0.35 : paramsB <= 9 ? 0.85 : paramsB <= 16 ? 1.45 : paramsB <= 36 ? 2.4 : 4.2;
  return Number((per8k * ctxFactor).toFixed(2));
}

export function assessModelHardwareFit(params: {
  modelName: string;
  paramsB?: number;
  quantization?: string;
  fileSizeBytes?: number;
  contextWindow?: number;
  hardware: HardwareFitProfile;
}): ModelFitAssessment {
  const paramsB = params.paramsB ?? inferParamsBillionsFromName(params.modelName);
  const quant = (params.quantization || inferQuantFromName(params.modelName)).toUpperCase();
  const weightsGb = estimateModelWeightsGb(paramsB, quant, params.fileSizeBytes);
  const kvGb = estimateKvCacheGb(paramsB, params.contextWindow ?? 8192);
  const totalGb = Number((weightsGb + kvGb).toFixed(2));

  const layers = paramsB <= 2 ? 24 : paramsB <= 5 ? 28 : paramsB <= 10 ? 32 : paramsB <= 18 ? 40 : paramsB <= 36 ? 64 : 80;
  const gpuPoolGb = params.hardware.gpu_present
    ? Math.max(0, params.hardware.gpu_vram_gb)
    : params.hardware.unified_memory_gb > 0
    ? params.hardware.unified_memory_gb * 0.65
    : 0;

  const usableRamGb = Math.max(1, params.hardware.system_ram_gb * 0.88);
  const usableGpuGb = Math.max(0, gpuPoolGb * 0.92);

  let tier: GpuOffloadTier;
  let badge: string;
  let offloadLayers = 0;
  let vramUsed = 0;
  let ramUsed = 0;
  let summary = "";

  if (gpuPoolGb > 0 && totalGb <= usableGpuGb) {
    tier = "full_gpu";
    badge = "Full GPU Offload";
    offloadLayers = layers;
    vramUsed = totalGb;
    ramUsed = 0.25;
    summary = `100% (${layers}/${layers} layers) fit in ${gpuPoolGb.toFixed(1)} GB VRAM (${totalGb.toFixed(1)} GB needed).`;
  } else if (gpuPoolGb >= 1.5 && totalGb <= usableGpuGb + usableRamGb * 0.78) {
    const ratio = Math.max(0.15, Math.min(0.92, (usableGpuGb - kvGb * 0.4) / Math.max(0.5, weightsGb)));
    offloadLayers = Math.max(1, Math.min(layers - 1, Math.round(layers * ratio)));
    vramUsed = Number(Math.min(gpuPoolGb, (weightsGb * offloadLayers) / layers + kvGb * 0.5).toFixed(2));
    ramUsed = Number(Math.max(0.4, totalGb - vramUsed).toFixed(2));
    tier = "partial_gpu";
    badge = "Partial GPU Offload";
    summary = `${offloadLayers}/${layers} layers on GPU (${vramUsed.toFixed(1)} GB VRAM + ${ramUsed.toFixed(1)} GB RAM split).`;
  } else if (totalGb <= usableRamGb) {
    tier = "cpu_ram";
    badge = "CPU / System RAM Mode";
    offloadLayers = 0;
    vramUsed = 0;
    ramUsed = totalGb;
    summary = `Runs on System RAM (${totalGb.toFixed(1)} / ${params.hardware.system_ram_gb.toFixed(1)} GB); slower token/s than GPU.`;
  } else {
    tier = "too_heavy";
    badge = "Likely Too Heavy";
    offloadLayers = 0;
    vramUsed = 0;
    ramUsed = totalGb;
    summary = `Requires ${totalGb.toFixed(1)} GB (weights ${weightsGb.toFixed(1)} GB + KV ${kvGb.toFixed(1)} GB), exceeding ${params.hardware.system_ram_gb.toFixed(1)} GB RAM — risk of OOM.`;
  }

  return {
    tier,
    badge,
    offload_layers: offloadLayers,
    total_layers: layers,
    weights_gb: weightsGb,
    kv_cache_gb: kvGb,
    total_footprint_gb: totalGb,
    vram_used_gb: vramUsed,
    ram_used_gb: ramUsed,
    summary,
  };
}
