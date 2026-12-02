<script setup lang="ts">
import { computed, ref, watchEffect, onMounted, onUnmounted } from 'vue'
import { extendWithMath } from '../lib/inputSanitation'

interface Params {
  t?: number;
  x?: number;
  y?: number;
  p1?: number;
  p2?: number;
  p3?: number;
  p4?: number;
  p5?: number;
  p6?: number;
  p7?: number;
  p8?: number;
  p9?: number;
}

const props = defineProps<{
  formula: string
  params: number[]
  size: number
  scaled?: boolean
  fillStyle?: string
}>()

const formula = computed(() => extendWithMath(props.formula))
const params = computed(() => props.params)
const { size } = props
const canvas = ref(null)
let animationFrameRequest: number
// t = elapsed time in 60fps-frame units (unbounded, frame-rate independent).
// Seamless loops are expressed in the formula, e.g. sin(... + t*PI/128) loops every 256 frames.
const FRAMES_PER_SECOND = 60
let t: number = 0
let startTime: number | null = null

// "expr"       -> monochrome: truthy pixels get the fill color (original behavior)
// "r;g;b"      -> RGB: each channel 0..255 (true = 255, false/NaN = 0, clamped); missing channels = 0
const evaled = (f: string): { fn: Function, rgb: boolean } => {
  const parts = f.split(';').map(s => s.trim()).filter(Boolean).slice(0, 3)
  const rgb = parts.length > 1
  const body = rgb ? `[${parts.join(',')}]` : parts[0]
  return { fn: eval(`({t,x,y,p1,p2,p3,p4,p5,p6,p7,p8,p9}) => ${body}`), rgb }
}

// channel value -> byte; NaN/negative/false -> 0, true -> 255
const channel = (v: any): number => v === true ? 255 : v > 0 ? (v < 255 ? v | 0 : 255) : 0

const parseParams = (p: number[]): Params => Object.fromEntries(p.map((v, i) => [`p${i+1}`, v]))

// Resolve any CSS color to RGBA bytes once, so pixels can be written directly
const toRGBA = (ctx: CanvasRenderingContext2D, color: string): [number, number, number, number] => {
  ctx.save()
  ctx.clearRect(0, 0, 1, 1)
  ctx.fillStyle = color
  ctx.fillRect(0, 0, 1, 1)
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
  ctx.clearRect(0, 0, 1, 1)
  ctx.restore()
  return [r, g, b, a]
}

let image: ImageData | null = null
let pixels: Uint32Array
let onColor = 0

// Writes all pixels into one buffer and blits once, instead of size² fillRect calls
const fill = (ctx: CanvasRenderingContext2D, size: number, f: Function, a: any, rgb: boolean) => {
  const half = size / 2
  pixels.fill(0)
  for (let y = 0; y < size; y++) {
    a.y = y - half
    const row = y * size
    for (let x = 0; x < size; x++) {
      a.x = x - half
      if (rgb) {
        const c = f(a)
        // little-endian ABGR word = RGBA bytes
        pixels[row + x] = ((255 << 24) | (channel(c[2]) << 16) | (channel(c[1]) << 8) | channel(c[0])) >>> 0
      } else if (f(a)) {
        pixels[row + x] = onColor
      }
    }
  }
  ctx.putImageData(image!, 0, 0)
}

// `t` as a standalone identifier, not the "t" in Math.sqrt / Math.atan etc.
const usesTime = (formula: string) => /(^|[^A-Za-z0-9_.])t(?![A-Za-z0-9_])/.test(formula)

const draw = (ctx: CanvasRenderingContext2D, size: number, formula: string, params: number[]) => {
  cancelAnimationFrame(animationFrameRequest)

  try {
    let { fn: f, rgb } = evaled(formula)
    let p: Params = parseParams(params)

    let a = { t, ...p }
    if (usesTime(formula)) {
      const animate = (timestamp: DOMHighResTimeStamp): void => {
        // the clock keeps running across formula/param edits
        if (startTime === null) startTime = timestamp
        t = (timestamp - startTime) / 1000 * FRAMES_PER_SECOND
        fill(ctx, size, f, { t, ...p }, rgb)
        animationFrameRequest = window.requestAnimationFrame(animate)
      }
      animationFrameRequest = window.requestAnimationFrame(animate)
    } else {
      fill(ctx, size, f, a, rgb)
    }
  } catch(e) {
    // propagate formula error up
    console.log(e)
  }
}

let stopWatching: any

onMounted(() => {
  const c = canvas.value as unknown as HTMLCanvasElement
  const ctx = c.getContext('2d') as CanvasRenderingContext2D
  const [r, g, b, al] = toRGBA(ctx, props.fillStyle || '#efefef')
  image = ctx.createImageData(size, size)
  pixels = new Uint32Array(image.data.buffer)
  // ImageData is little-endian RGBA on all mainstream platforms
  onColor = ((al << 24) | (b << 16) | (g << 8) | r) >>> 0

  stopWatching = watchEffect(() => draw(ctx, size, formula.value, params.value))
})

onUnmounted(() => {
  stopWatching()
  cancelAnimationFrame(animationFrameRequest)
})
</script>

<template>
  <div class="renderer" :class="{ scaled }">
    <canvas class="canvas" ref="canvas" :width="size" :height="size"></canvas>
  </div>
</template>

<style scoped>
  .renderer {
    /* background-color: #111; */
    background-color: #efefef;
    border-radius: 6px;
    padding: 6px;
  }
  .scaled .canvas {
    width: 256px;
    height: 256px;
  }

  .canvas {
    width: 512px;
    height: 512px;
    display: flex;
    justify-content: center;
    align-items: center;
    background-color: #111;
    border-radius: 6px;
  }
</style>
