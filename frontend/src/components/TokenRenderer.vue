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
let t: number = 0
// let forward: boolean = true

const evaled = (f: string) => {
  return eval(`({t,x,y,p1,p2,p3,p4,p5,p6,p7,p8,p9}) => ${f}`)
}

const parseParams = (p: number[]): Params => Object.fromEntries(p.map((v, i) => [`p${i+1}`, v]))

const fill = (ctx: CanvasRenderingContext2D, size: number, f: Function, a: any) => {
  ctx.clearRect(0, 0, size, size)

  for (a.x = -size/2; a.x < size/2; a.x++) {
    for (a.y = -size/2; a.y < size/2; a.y++) {
      f(a) && ctx.fillRect(a.x + size/2, a.y + size/2, 1, 1)
    }
  }
}

const draw = (ctx: CanvasRenderingContext2D, size: number, formula: string, params: number[]) => {
  cancelAnimationFrame(animationFrameRequest)

  try {
    let f = evaled(formula)
    let p: Params = parseParams(params)

    let a = { t, ...p }
      console.log(formula)
    if (formula.indexOf('t') > -1) {
      const animate = (timestamp: DOMHighResTimeStamp): void => {
        fill(ctx, size, f, { t, ...p })
        // if (t > 255) { forward = false }
        // if (t < 1) { forward = true }
        t > 255 ? t = 0 : t += 1
        animationFrameRequest = window.requestAnimationFrame(animate)
      }
      animationFrameRequest = window.requestAnimationFrame(animate)
    } else {
      fill(ctx, size, f, a)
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
  ctx.fillStyle = props.fillStyle || '#efefef'

  stopWatching = watchEffect(() => draw(ctx, size, formula.value, params.value))
})

onUnmounted(() => {
  stopWatching()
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
