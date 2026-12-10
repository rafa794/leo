/** Leo runs AI on the GPU when there is one and on the CPU otherwise: this tells which (no ONNX import here). */
let gpuOk: Promise<boolean> | null = null;
/** a usable WebGPU adapter (checked once) */
export function hasGpu() {
  gpuOk ??= (async () => {
    try {
      const g = (globalThis.navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
      return !!g && !!(await g.requestAdapter());
    } catch {
      return false;
    }
  })();
  return gpuOk;
}
