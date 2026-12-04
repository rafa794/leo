/** Where the big downloaded AI models live (pinned versions: the cache in lib/modelCache.ts is keyed by URL). */

/** LaMa inpainting (Apache-2.0), big-lama exported to ONNX by Carve — "Borrar objetos" high quality, ~200 MB */
export const LAMA_URL = 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx';
export const LAMA_MB = 198;

/** MediaPipe interactive segmenter "MagicTouch" (Apache-2.0) — "Selección inteligente": tap an object to select it */
export const MAGIC_TOUCH_URL = 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite';

/** "Recorte" (background removal, photos): MODNet (Apache-2.0) for people, ISNet general-use (Apache-2.0) for anything */
export type CutoutModel = 'modnet' | 'isnet';
export const CUTOUT_MODELS: Record<CutoutModel, { url: string; mb: number; mean: number[]; std: number[]; logits: boolean; first?: boolean; normalize?: boolean }> = {
  modnet: {
    url: 'https://huggingface.co/Xenova/modnet/resolve/fa2fa546052fba4c08921230a26cc69a333fca12/onnx/model_quantized.onnx',
    mb: 7,
    mean: [0.5, 0.5, 0.5],
    std: [0.5, 0.5, 0.5],
    logits: false,
  },
  // ISNet "general-use" (DIS, Apache-2.0, xuebinqin) — BiRefNet-lite ran out of memory in WebAssembly at 1024 px
  isnet: {
    url: 'https://huggingface.co/jellybox/isnet-general-use/resolve/bc3706ce4ee38a3db2c3c58082a92582fcdfcfdc/isnet-general-use_1024.onnx',
    mb: 179,
    mean: [0.5, 0.5, 0.5],
    std: [1, 1, 1],
    logits: false,
    first: true,
    normalize: true,
  },
};
