<script setup lang="ts">
import { computed, ref, watchEffect, onMounted, onUnmounted } from 'vue'
import { extendWithMath } from '../lib/inputSanitation'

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

// channel value -> byte; NaN/negative/false -> 0, true -> 255
const channel = (v: any): number => v === true ? 255 : v > 0 ? (v < 255 ? v | 0 : 255) : 0

type Renderer = (pixels: Uint32Array, ch: typeof channel, on: number, t: number, ...p: (number | undefined)[]) => void

// Compiles the formula together with the whole pixel loop into one function, so the JIT
// optimizes them as a unit: no per-pixel call, no argument object, no per-pixel array for RGB.
// "expr"  -> monochrome: truthy pixels get the fill color (original behavior)
// "r;g;b" -> RGB: each channel 0..255 (true = 255, false/NaN = 0, clamped); missing channels = 0
const compile = (f: string, size: number): Renderer => {
  const parts = f.split(';').map(s => s.trim()).filter(Boolean).slice(0, 3)
  const half = size / 2
  const body = parts.length > 1
    // little-endian ABGR word = RGBA bytes; channels evaluated in r, g, b order
    ? `const r=(${parts[0]}),g=(${parts[1]}),b=(${parts[2] ?? 0});` +
      `px[i++]=((255<<24)|(ch(b)<<16)|(ch(g)<<8)|ch(r))>>>0;`
    : `px[i++]=(${parts[0]})?on:0;`
  return new Function('px', 'ch', 'on', 't', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9',
    `let i=0;for(let y=${-half};y<${half};y++)for(let x=${-half};x<${half};x++){${body}}`) as Renderer
}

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

// Renders all pixels into one buffer and blits once
const fill = (ctx: CanvasRenderingContext2D, render: Renderer, t: number, params: number[]) => {
  render(pixels, channel, onColor, t, ...params.slice(0, 9))
  ctx.putImageData(image!, 0, 0)
}

// `t` as a standalone identifier, not the "t" in Math.sqrt / Math.atan etc.
const usesTime = (formula: string) => /(^|[^A-Za-z0-9_.])t(?![A-Za-z0-9_])/.test(formula)

const draw = (ctx: CanvasRenderingContext2D, size: number, formula: string, params: number[]) => {
  cancelAnimationFrame(animationFrameRequest)

  try {
    const render = compile(formula, size)

    if (usesTime(formula)) {
      const animate = (timestamp: DOMHighResTimeStamp): void => {
        // the clock keeps running across formula/param edits
        if (startTime === null) startTime = timestamp
        t = (timestamp - startTime) / 1000 * FRAMES_PER_SECOND
        fill(ctx, render, t, params)
        animationFrameRequest = window.requestAnimationFrame(animate)
      }
      animationFrameRequest = window.requestAnimationFrame(animate)
    } else {
      fill(ctx, render, t, params)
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
