<script setup lang="ts">
import { computed, ref, watchEffect, onMounted, onUnmounted } from 'vue'
import { extendWithMath } from '../lib/inputSanitation'
import { channel, compileCPU, compilePixel, CPURenderer } from '../lib/cpuRenderer'
import type { GLRenderer } from '../lib/glRenderer'
import { compileGL } from '../lib/glRenderer'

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
let onRGBA: [number, number, number, number] = [0, 0, 0, 0]

// GPU by default; ?renderer=cpu forces the reference renderer
const preferGPU = new URLSearchParams(window.location.search).get('renderer') !== 'cpu'

// Renders all pixels into one buffer and blits once
const fill = (ctx: CanvasRenderingContext2D, render: CPURenderer, t: number, params: number[]) => {
  render(pixels, channel, onColor, t, ...params.slice(0, 9))
  ctx.putImageData(image!, 0, 0)
}

// The GPU computes in float32; formulas that depend on double precision (huge powers,
// sin-hash noise, ...) render differently. Draw one GPU frame and spot-check a grid of
// pixels against the CPU reference; on real disagreement (not just edge pixels) use the CPU.
const gpuAgrees = (ctx: CanvasRenderingContext2D, gpu: GLRenderer, formula: string, t: number, params: number[]): boolean => {
  gpu(ctx, t, params, onRGBA)
  const d = ctx.getImageData(0, 0, size, size).data
  const pixel = compilePixel(formula)
  const p = params.slice(0, 9), half = size / 2, STEP = 8
  let bad = 0, n = 0
  for (let j = STEP >> 1; j < size; j += STEP) for (let i = STEP >> 1; i < size; i += STEP) {
    const w = pixel(channel, onColor, t, i - half, j - half, ...p)
    const o = (j * size + i) * 4
    n++
    if (Math.abs(d[o] - (w & 255)) > 1 || Math.abs(d[o + 1] - (w >> 8 & 255)) > 1 ||
        Math.abs(d[o + 2] - (w >> 16 & 255)) > 1 || Math.abs(d[o + 3] - (w >>> 24)) > 1) bad++
  }
  return bad <= n * 0.005
}

// `t` as a standalone identifier, not the "t" in Math.sqrt / Math.atan etc.
const usesTime = (formula: string) => /(^|[^A-Za-z0-9_.])t(?![A-Za-z0-9_])/.test(formula)

const draw = (ctx: CanvasRenderingContext2D, size: number, formula: string, params: number[]) => {
  cancelAnimationFrame(animationFrameRequest)

  try {
    let gpu = preferGPU ? compileGL(formula, size) : null
    if (gpu && !gpuAgrees(ctx, gpu, formula, t, params)) gpu = null
    const cpu = gpu ? null : compileCPU(formula, size)
    const frame = (t: number) => gpu ? gpu(ctx, t, params, onRGBA) : fill(ctx, cpu!, t, params)

    if (usesTime(formula)) {
      const animate = (timestamp: DOMHighResTimeStamp): void => {
        // the clock keeps running across formula/param edits
        if (startTime === null) startTime = timestamp
        t = (timestamp - startTime) / 1000 * FRAMES_PER_SECOND
        frame(t)
        animationFrameRequest = window.requestAnimationFrame(animate)
      }
      animationFrameRequest = window.requestAnimationFrame(animate)
    } else {
      frame(t)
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
  onRGBA = [r, g, b, al]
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
    box-sizing: border-box;
    width: 100%;
    max-width: 524px;
  }
  .scaled {
    max-width: 268px;
  }

  .canvas {
    display: block;
    width: 100%;
    height: auto;
    aspect-ratio: 1;
    background-color: #111;
    border-radius: 6px;
  }
</style>
