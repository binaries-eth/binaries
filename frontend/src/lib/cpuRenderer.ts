// Reference renderer (same semantics as the image API).

// channel value -> byte; NaN/negative/false -> 0, true -> 255
export const channel = (v: any): number => v === true ? 255 : v > 0 ? (v < 255 ? v | 0 : 255) : 0

export type CPURenderer = (pixels: Uint32Array, ch: typeof channel, on: number, t: number, ...p: (number | undefined)[]) => void
export type PixelFn = (ch: typeof channel, on: number, t: number, x: number, y: number, ...p: (number | undefined)[]) => number

const PARAMS = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9']

// "expr"  -> monochrome: truthy pixels get the fill color (original behavior)
// "r;g;b" -> RGB: each channel 0..255 (true = 255, false/NaN = 0, clamped); missing channels = 0
// Returns statements computing `w`, the pixel as a little-endian ABGR word (= RGBA bytes).
const pixelWord = (f: string): string => {
  const parts = f.split(';').map(s => s.trim()).filter(Boolean).slice(0, 3)
  return parts.length > 1
    // channels evaluated in r, g, b order
    ? `const r=(${parts[0]}),g=(${parts[1]}),b=(${parts[2] ?? 0});` +
      `const w=((255<<24)|(ch(b)<<16)|(ch(g)<<8)|ch(r))>>>0;`
    : `const w=(${parts[0]})?on:0;`
}

// Compiles the formula together with the whole pixel loop into one function, so the JIT
// optimizes them as a unit: no per-pixel call, no argument object, no per-pixel array for RGB.
export const compileCPU = (f: string, size: number): CPURenderer => {
  const half = size / 2
  return new Function('px', 'ch', 'on', 't', ...PARAMS,
    `let i=0;for(let y=${-half};y<${half};y++)for(let x=${-half};x<${half};x++){${pixelWord(f)}px[i++]=w;}`) as CPURenderer
}

// Single pixel, for spot-checking other renderers against this one.
export const compilePixel = (f: string): PixelFn =>
  new Function('ch', 'on', 't', 'x', 'y', ...PARAMS, `${pixelWord(f)}return w;`) as PixelFn
