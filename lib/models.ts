export interface ModelSpec {
  id: string;
  name: string;
  wireModel: string;
  defaultThinkingBudget: number;
  description: string;
  tier: string;
  speed: string;
  contextWindow: number;
  maxOutputTokens?: number;
  useThinkingLevel?: boolean;
  isWebSearch?: boolean;
  capabilities?: {
    thinking: boolean;
    thinking_levels?: string[];
    google_search: boolean;
    function_calling: boolean;
    vision: boolean;
    audio: boolean;
    video: boolean;
    youtube_url: boolean;
    documents: boolean;
  };
}

const HELIUM_CAPABILITIES = {
  thinking: true,
  thinking_levels: ['low', 'medium', 'high', 'xhigh'],
  google_search: true,
  function_calling: true,
  vision: true,
  audio: true,
  video: true,
  youtube_url: true,
  documents: true,
};

export const GOOGLE_SUPPORTED_MODELS: ModelSpec[] = [
  // 1. Gemini 4 Helium (CloudCode PA wire ID: gemini-helium-{tier}) — web search + full modalities enabled by default
  {
    id: 'gemini-4-helium',
    name: 'Gemini 4 Helium',
    wireModel: 'gemini-helium-medium',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Helium with native Google Search grounding, thinkingLevel (low/medium/high/xhigh), tool calling, 256K output, and full multimodal inputs (images, audio, video, YouTube URLs, PDF/Office docs).',
    tier: 'Gemini 4',
    speed: 'Balanced',
    contextWindow: 1048576,
    maxOutputTokens: 262144,
    useThinkingLevel: true,
    isWebSearch: true,
    capabilities: HELIUM_CAPABILITIES,
  },
  {
    id: 'gemini-4-helium-low',
    name: 'Gemini 4 Helium (Low)',
    wireModel: 'gemini-helium-low',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Helium (low thinkingLevel) with native Google Search grounding and full multimodal inputs.',
    tier: 'Low',
    speed: 'Fast',
    contextWindow: 1048576,
    maxOutputTokens: 262144,
    useThinkingLevel: true,
    isWebSearch: true,
    capabilities: HELIUM_CAPABILITIES,
  },
  {
    id: 'gemini-4-helium-medium',
    name: 'Gemini 4 Helium (Medium)',
    wireModel: 'gemini-helium-medium',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Helium (medium thinkingLevel) with native Google Search grounding and full multimodal inputs.',
    tier: 'Medium',
    speed: 'Balanced',
    contextWindow: 1048576,
    maxOutputTokens: 262144,
    useThinkingLevel: true,
    isWebSearch: true,
    capabilities: HELIUM_CAPABILITIES,
  },
  {
    id: 'gemini-4-helium-high',
    name: 'Gemini 4 Helium (High)',
    wireModel: 'gemini-helium-high',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Helium (high thinkingLevel) with native Google Search grounding and full multimodal inputs.',
    tier: 'High',
    speed: 'Deep',
    contextWindow: 1048576,
    maxOutputTokens: 262144,
    useThinkingLevel: true,
    isWebSearch: true,
    capabilities: HELIUM_CAPABILITIES,
  },
  {
    id: 'gemini-4-helium-xhigh',
    name: 'Gemini 4 Helium (XHigh)',
    wireModel: 'gemini-helium-xhigh',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Helium (xhigh thinkingLevel) with native Google Search grounding and full multimodal inputs.',
    tier: 'XHigh',
    speed: 'Deep',
    contextWindow: 1048576,
    maxOutputTokens: 262144,
    useThinkingLevel: true,
    isWebSearch: true,
    capabilities: HELIUM_CAPABILITIES,
  },
  {
    id: 'gemini-4-helium-search',
    name: 'Gemini 4 Helium (Search)',
    wireModel: 'gemini-helium-medium',
    defaultThinkingBudget: 0,
    description: 'Explicit alias for Gemini 4 Helium with native Google Search grounding and full multimodal inputs.',
    tier: 'Search',
    speed: 'Balanced',
    contextWindow: 1048576,
    maxOutputTokens: 262144,
    useThinkingLevel: true,
    isWebSearch: true,
    capabilities: HELIUM_CAPABILITIES,
  },

  // 2. Gemini 4 Hydrogen (CloudCode PA wire ID: gemini-4-hydrogen-{tier})
  {
    id: 'gemini-4-hydrogen',
    name: 'Gemini 4 Hydrogen',
    wireModel: 'gemini-4-hydrogen-medium',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Hydrogen with configurable thinkingLevel (low, medium, high, xhigh).',
    tier: 'Gemini 4',
    speed: 'Fast',
    contextWindow: 1048576,
    useThinkingLevel: true,
  },
  {
    id: 'gemini-4-hydrogen-low',
    name: 'Gemini 4 Hydrogen (Low)',
    wireModel: 'gemini-4-hydrogen-low',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Hydrogen with low thinkingLevel.',
    tier: 'Low',
    speed: 'Ultra-Fast',
    contextWindow: 1048576,
    useThinkingLevel: true,
  },
  {
    id: 'gemini-4-hydrogen-medium',
    name: 'Gemini 4 Hydrogen (Medium)',
    wireModel: 'gemini-4-hydrogen-medium',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Hydrogen with medium thinkingLevel.',
    tier: 'Medium',
    speed: 'Fast',
    contextWindow: 1048576,
    useThinkingLevel: true,
  },
  {
    id: 'gemini-4-hydrogen-high',
    name: 'Gemini 4 Hydrogen (High)',
    wireModel: 'gemini-4-hydrogen-high',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Hydrogen with high thinkingLevel.',
    tier: 'High',
    speed: 'Deep',
    contextWindow: 1048576,
    useThinkingLevel: true,
  },
  {
    id: 'gemini-4-hydrogen-xhigh',
    name: 'Gemini 4 Hydrogen (XHigh)',
    wireModel: 'gemini-4-hydrogen-xhigh',
    defaultThinkingBudget: 0,
    description: 'Google Gemini 4 Hydrogen with xhigh thinkingLevel.',
    tier: 'XHigh',
    speed: 'Deep',
    contextWindow: 1048576,
    useThinkingLevel: true,
  },
];

export const SUPPORTED_MODELS: ModelSpec[] = [...GOOGLE_SUPPORTED_MODELS];

export function resolveModel(
  modelId: string
): {
  wireModel: string;
  defaultThinkingBudget: number;
  isWebSearch?: boolean;
  targetAccount?: string;
  isDedicatedCohort?: boolean;
  useThinkingLevel?: boolean;
} | null {
  if (!modelId) return null;
  let clean = modelId.trim().toLowerCase();

  if (clean.startsWith('gemin-') || clean.startsWith('gemni-')) {
    clean = 'gemini-' + clean.slice(6);
  }

  for (const suffix of ['-vision', ':vision', '-multimodal', ':multimodal', '-omni', ':omni', '-audio', ':audio', '-video', ':video']) {
    if (clean.endsWith(suffix)) {
      clean = clean.slice(0, -suffix.length);
      break;
    }
  }

  let isWebSearch = false;
  let baseClean = clean;
  for (const s of [':search', '-search', ':web', '-web']) {
    if (baseClean.endsWith(s)) {
      isWebSearch = true;
      baseClean = baseClean.slice(0, -s.length);
      break;
    }
  }

  if (isWebSearch && baseClean) {
    const baseResolved = resolveModel(baseClean);
    if (baseResolved) {
      return { ...baseResolved, isWebSearch: true };
    }
  }

  const pickTier = (id: string): 'low' | 'medium' | 'high' | 'xhigh' => {
    if (id.includes('xhigh') || id.includes('extra') || id.includes('max')) return 'xhigh';
    if (id.includes('high')) return 'high';
    if (id.includes('low')) return 'low';
    return 'medium';
  };

  if (
    clean === 'gemini-4-helium' ||
    clean === 'gemini-helium' ||
    clean === 'helium' ||
    /^gemini-(?:4-)?helium[-:](?:low|medium|med|high|xhigh|extra|max)$/.test(clean) ||
    /^helium[-:](?:low|medium|med|high|xhigh|extra|max)$/.test(clean)
  ) {
    const tier = pickTier(clean);
    return {
      wireModel: `gemini-helium-${tier}`,
      defaultThinkingBudget: 0,
      useThinkingLevel: true,
    };
  }

  if (
    clean === 'gemini-4-hydrogen' ||
    clean === 'gemini-hydrogen' ||
    clean === 'hydrogen' ||
    /^gemini-(?:4-)?hydrogen[-:](?:low|medium|med|high|xhigh|extra|max)$/.test(clean) ||
    /^hydrogen[-:](?:low|medium|med|high|xhigh|extra|max)$/.test(clean)
  ) {
    const tier = pickTier(clean);
    return {
      wireModel: `gemini-4-hydrogen-${tier}`,
      defaultThinkingBudget: 0,
      useThinkingLevel: true,
    };
  }

  return null;
}
