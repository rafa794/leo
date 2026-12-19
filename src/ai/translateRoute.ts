/**
 * «Traductor de vídeo»: which Opus-MT models (Helsinki-NLP, CC-BY-4.0, ONNX copies by Xenova) translate one language
 * into another. Pure, so it is unit-tested. Every model is pinned to a Hugging Face commit and downloaded once
 * (~110 MB each, q8), cached by transformers.js like the other AI models.
 */
export type Lang = 'es' | 'en' | 'fr' | 'pt' | 'it' | 'de';

/** the six languages Leo has Piper voices for (so every translation can also be dubbed) */
export const TRANSLATE_LANGS: { id: Lang; label: string; whisper: string }[] = [
  { id: 'es', label: 'Español', whisper: 'spanish' },
  { id: 'en', label: 'Inglés', whisper: 'english' },
  { id: 'fr', label: 'Francés', whisper: 'french' },
  { id: 'pt', label: 'Portugués', whisper: 'portuguese' },
  { id: 'it', label: 'Italiano', whisper: 'italian' },
  { id: 'de', label: 'Alemán', whisper: 'german' },
];

/** Xenova/opus-mt-<pair> → pinned revision */
export const OPUS_MODELS: Record<string, string> = {
  'en-es': '4b002a4c7edd54a7ced58877258b87f7efd3f892',
  'es-en': 'eadfd7c658a9d8929ac3b8e996b68a68e2c7d480',
  'en-fr': '28726206f80896b90035bd99cccd5cc1e151f916',
  'fr-en': '6b166a182780e118c997879d0ad5be4b53671644',
  'en-de': '1ca130c44c4c5441ef16d48aae521a424ab644f7',
  'de-en': '399dfd68706739fffd503f876093e455ae268a06',
  'en-it': '075406e3c8c2c30634d4a1bd8f00c21d9e162011',
  'it-en': 'fd0b89b9c052adc1f2f64152f555aa17353728be',
  'es-fr': '3bef5f612825d503f6fb85e0527a1fe30f2578c2',
  'fr-es': '962338be51033b548c13dbb6f4da3ddb8c8aba0e',
  'es-de': '7f493e4b81b684478396f37de4c1ebc28ecd5855',
  'de-es': 'd339419ee3bda301bdcd00249d4436b74664ee7e',
  'es-it': '596c67cda7cb919f0d67221f3a31bd7df79f19d0',
  'it-es': '0eba27fe6da2208231ea5e7047b0f62241ffc2bb',
  // Portuguese has no single pair: English ↔ the Romance family (target picked with a >>pt_br<< token)
  'en-ROMANCE': '9d2ba69ac80c8e8453c3d9a1e2323a0e7b8ca3cd',
  'ROMANCE-en': 'f60feaabe8bb435a5871e7702b25f53a01e770f8',
};

export interface Step {
  model: string;
  revision: string;
  /** token put before each sentence (multi-target models) */
  prefix: string;
}

function direct(from: Lang, to: Lang): Step | null {
  if (OPUS_MODELS[`${from}-${to}`]) return { model: `Xenova/opus-mt-${from}-${to}`, revision: OPUS_MODELS[`${from}-${to}`], prefix: '' };
  if (from === 'en' && to === 'pt') return { model: 'Xenova/opus-mt-en-ROMANCE', revision: OPUS_MODELS['en-ROMANCE'], prefix: '>>pt_br<< ' };
  if (from === 'pt' && to === 'en') return { model: 'Xenova/opus-mt-ROMANCE-en', revision: OPUS_MODELS['ROMANCE-en'], prefix: '' };
  return null;
}

/** The models to run in order: one when a direct pair exists, else two through English. Empty for the same language. */
export function translationRoute(from: Lang, to: Lang): Step[] {
  if (from === to) return [];
  const d = direct(from, to);
  if (d) return [d];
  const a = direct(from, 'en'), b = direct('en', to);
  if (!a || !b) throw new Error(`No hay modelo para ${from} → ${to}`);
  return [a, b];
}

/**
 * Speed for a dubbed line so it fits before the next caption starts: normal when it fits, faster up to `max`
 * (beyond that it would sound rushed — the line then runs a little into the next one).
 */
export function dubSpeed(spoken: number, slot: number, max = 1.5) {
  if (slot <= 0 || spoken <= slot) return 1;
  return Math.min(max, spoken / slot);
}

/**
 * Android: the same job with the Firefox Translations models (Mozilla, MPL-2.0), much better and faster there
 * (cpp/words.h). Only to and from English; pinned to one training run each, from Mozilla's public bucket.
 */
export const FIREFOX_URL = 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/models/';
const FIREFOX: Record<string, string> = {
  'es-en': 'retrain_hr_HbNjJ60BTwmVTbhfFxuduA',
  'en-es': 'retrain_hr_fix_names_CUAEXUHoQum_cFqh-ZAryw',
  'fr-en': 'retrain_hr_EFgIftH_RrCyzl5gjemVNg',
  'en-fr': 'retrain_hr_NLIxDbE1TBGyOTI-zwZagw',
  'de-en': 'retrain_hr2_WZOW24i4QJmIib61LeHfwg',
  'en-de': 'retrain_hr_fix_names_SCgGhxUPQ2WAECHLRtzrMg',
  'it-en': 'retrain_hr_d1nPDwVeSD6t-HdtWA4xNg',
  'en-it': 'retrain_hr_fix_names_GPSr_u8PSmC9fOx1ZDCHoA',
  'pt-en': 'retrain_hr_drxrs5bGSsOWvfK9lyZISw',
  'en-pt': 'retrain_hr_fix_names_Vnb0RUXTTd67hR-oLHM3eg',
};
export function firefoxRoute(from: Lang, to: Lang): { model: string; vocab: string }[] {
  if (from === to) return [];
  const pairs = from === 'en' || to === 'en' ? [[from, to]] : [[from, 'en'], ['en', to]];
  return pairs.map(([a, b]) => {
    const dir = `${a}-${b}/${FIREFOX[`${a}-${b}`]}/exported/`;
    return { model: `${dir}model.${a}${b}.intgemm.alphas.bin.gz`, vocab: `${dir}vocab.${a}${b}.spm.gz` };
  });
}
