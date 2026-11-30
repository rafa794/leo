/** Where the big downloaded AI models live (pinned versions: the cache in lib/modelCache.ts is keyed by URL). */

/** LaMa inpainting (Apache-2.0), big-lama exported to ONNX by Carve — "Borrar objetos" high quality, ~200 MB */
export const LAMA_URL = 'https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx';
export const LAMA_MB = 198;

/** MediaPipe interactive segmenter "MagicTouch" (Apache-2.0) — "Selección inteligente": tap an object to select it */
export const MAGIC_TOUCH_URL = 'https://storage.googleapis.com/mediapipe-models/interactive_segmenter/magic_touch/float32/1/magic_touch.tflite';
