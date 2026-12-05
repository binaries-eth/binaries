// GPU renderer: translates the (sanitized, Math.-prefixed) formula language to a WebGL2
// fragment shader. Semantics mirror JS (truthiness, %, **, ToInt32 bitwise ops, NaN channels),
// but the GPU computes in float32, so formulas that depend on double precision (sin-hash noise,
// big integer products, modular arithmetic on large values) can render differently from the
// CPU / API. Anything the translator doesn't support returns null -> caller falls back to CPU.

// Expression types: float, bool, int (ToInt32 result) and uint (>>> result). Bitwise chains
// stay in integers, since float32 can't hold every 32-bit value.
type Kind = 'f' | 'b' | 'i' | 'u'
type Node = { code: string; kind: Kind }

const f = (code: string): Node => ({ code, kind: 'f' })
const b = (code: string): Node => ({ code, kind: 'b' })
const int = (code: string): Node => ({ code, kind: 'i' })
const F = (n: Node) => n.kind === 'f' ? n.code : `float(${n.code})`
const B = (n: Node) => n.kind === 'b' ? n.code : n.kind === 'f' ? `tru(${n.code})` : `(${n.code}!=${n.kind === 'u' ? '0u' : '0'})`
const I = (n: Node) => n.kind === 'i' ? n.code : n.kind === 'u' ? `int(${n.code})` : `toI(${F(n)})`

const PREC: Record<string, number> = {
  '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5,
  '==': 6, '!=': 6, '===': 6, '!==': 6,
  '<': 7, '>': 7, '<=': 7, '>=': 7,
  '<<': 8, '>>': 8, '>>>': 8,
  '+': 9, '-': 9, '*': 10, '/': 10, '%': 10, '**': 11,
}

const VARS = new Set(['x', 'y', 't', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'])

const CONSTS: Record<string, number> = {
  PI: Math.PI, E: Math.E, LN2: Math.LN2, LN10: Math.LN10, LOG2E: Math.LOG2E,
  LOG10E: Math.LOG10E, SQRT2: Math.SQRT2, SQRT1_2: Math.SQRT1_2,
}

// Math.fn -> GLSL function taking floats
const FN1: Record<string, string> = {
  abs: 'abs', floor: 'floor', ceil: 'ceil', sign: 'sign', trunc: 'trunc',
  sin: 'sin', cos: 'cos', tan: 'tan', asin: 'asin', acos: 'acos', atan: 'atan',
  sinh: 'sinh', cosh: 'cosh', tanh: 'tanh', asinh: 'asinh', acosh: 'acosh', atanh: 'atanh',
  exp: 'exp', sqrt: 'jssqrt', log: 'jslog', log2: 'jslog2', log10: 'jslog10',
  cbrt: 'jscbrt', round: 'jsround', fround: '', expm1: 'jsexpm1', log1p: 'jslog1p',
}
const FN2: Record<string, string> = { atan2: 'jsatan2', pow: 'jspow' }

const lit = (n: number): string => {
  if (!isFinite(n)) throw new Error('non-finite literal')
  const s = String(n)
  return /[.e]/.test(s) ? s : s + '.0'
}

const TOKEN = /0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|>>>|===|!==|\*\*|<<|>>|<=|>=|==|!=|&&|\|\||[-+*\/%<>&|^!~?:(),=]/y

const tokenize = (s: string): string[] => {
  const out: string[] = []
  let i = 0
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue }
    TOKEN.lastIndex = i
    const m = TOKEN.exec(s)
    if (!m) throw new Error(`unexpected '${s[i]}'`)
    out.push(m[0])
    i = TOKEN.lastIndex
  }
  return out
}

const binary = (op: string, l: Node, r: Node): Node => {
  switch (op) {
    case '+': case '-': case '*': case '/': return f(`(${F(l)}${op}${F(r)})`)
    case '%': return f(`jsmod(${F(l)},${F(r)})`)
    case '**': return f(`jspow(${F(l)},${F(r)})`)
    case '<': case '>': case '<=': case '>=': return b(`(${F(l)}${op}${F(r)})`)
    case '==': case '===': return b(`(${F(l)}==${F(r)})`)
    case '!=': case '!==': return b(`(${F(l)}!=${F(r)})`)
    case '&': case '|': case '^': return int(`(${I(l)}${op}${I(r)})`)
    case '<<': return int(`int(uint(${I(l)})<<uint(${I(r)}&31))`)
    case '>>': return int(`(${I(l)}>>(${I(r)}&31))`)
    case '>>>': return { code: `(uint(${I(l)})>>uint(${I(r)}&31))`, kind: 'u' }
    case '&&': return l.kind === 'b' && r.kind === 'b' ? b(`(${l.code}&&${r.code})`) : f(`(${B(l)}?${F(r)}:${F(l)})`)
    case '||': return l.kind === 'b' && r.kind === 'b' ? b(`(${l.code}||${r.code})`) : f(`(${B(l)}?${F(l)}:${F(r)})`)
  }
  throw new Error(`operator ${op}`)
}

class Parser {
  private i = 0
  constructor(private tokens: string[]) {}

  parse(): Node {
    const n = this.sequence()
    if (this.i < this.tokens.length) throw new Error(`unexpected '${this.tokens[this.i]}'`)
    return n
  }
  private peek() { return this.tokens[this.i] }
  private next() {
    if (this.i >= this.tokens.length) throw new Error('unexpected end')
    return this.tokens[this.i++]
  }
  private expect(tok: string) {
    if (this.next() !== tok) throw new Error(`expected '${tok}'`)
  }

  // a, b, c  -> evaluates left to right, value of the last
  private sequence(): Node {
    let n = this.assignment()
    while (this.peek() === ',') {
      this.next()
      const r = this.assignment()
      n = { code: `(${n.code},${r.code})`, kind: r.kind }
    }
    return n
  }

  // p1..p9 = expr  -> params double as per-pixel temporaries (plain JS on the CPU/API side)
  private assignment(): Node {
    const tok = this.peek()
    if (tok && /^p[1-9]$/.test(tok) && this.tokens[this.i + 1] === '=') {
      this.i += 2
      return f(`(${tok}=${F(this.assignment())})`)
    }
    return this.ternary()
  }

  private ternary(): Node {
    const c = this.binary(1)
    if (this.peek() !== '?') return c
    this.next()
    const a = this.assignment()
    this.expect(':')
    const e = this.assignment()
    return a.kind === 'b' && e.kind === 'b'
      ? b(`(${B(c)}?${a.code}:${e.code})`)
      : f(`(${B(c)}?${F(a)}:${F(e)})`)
  }

  private binary(min: number): Node {
    let left = this.unary()
    for (;;) {
      const op = this.peek()
      const p = op === undefined ? undefined : PREC[op]
      if (p === undefined || p < min) return left
      this.next()
      left = binary(op, left, this.binary(op === '**' ? p : p + 1))
    }
  }

  private unary(): Node {
    switch (this.peek()) {
      case '-': this.next(); return f(`(-${F(this.unary())})`)
      case '+': this.next(); return f(F(this.unary()))
      case '!': this.next(); return b(`(!${B(this.unary())})`)
      case '~': this.next(); return int(`(~${I(this.unary())})`)
    }
    return this.primary()
  }

  private primary(): Node {
    const tok = this.next()
    if (tok === '(') {
      const n = this.sequence()
      this.expect(')')
      return n
    }
    if (/^[\d.]/.test(tok)) return f(lit(Number(tok)))
    if (!/^[A-Za-z_$]/.test(tok)) throw new Error(`unexpected '${tok}'`)

    if (VARS.has(tok)) return f(tok)
    const m = /^Math\.(\w+)$/.exec(tok)
    if (!m) throw new Error(`unknown identifier ${tok}`)
    const name = m[1]
    if (name in CONSTS) return f(lit(CONSTS[name]))

    this.expect('(')
    const args: Node[] = []
    if (this.peek() !== ')') {
      for (;;) {
        args.push(this.assignment())
        if (this.peek() !== ',') break
        this.next()
      }
    }
    this.expect(')')
    const a = args.map(F)

    if (name in FN1 && a.length === 1) return f(`${FN1[name]}(${a[0]})`)
    if (name in FN2 && a.length === 2) return f(`${FN2[name]}(${a[0]},${a[1]})`)
    if ((name === 'min' || name === 'max') && a.length >= 1)
      return f(a.reduce((acc, v) => `${name}(${acc},${v})`))
    if (name === 'hypot' && a.length >= 1) return f(`sqrt(${a.map(v => `(${v})*(${v})`).join('+')})`)
    if (name === 'imul' && a.length === 2) return int(`(${I(args[0])}*${I(args[1])})`)
    throw new Error(`unsupported Math.${name}/${a.length}`)
  }
}

const PRELUDE = `#version 300 es
precision highp float;
precision highp int;
uniform float t, u_p1, u_p2, u_p3, u_p4, u_p5, u_p6, u_p7, u_p8, u_p9, u_nan, u_inf, u_size;
uniform vec4 u_on;
out vec4 o;
// NaN/Infinity come in as uniforms: compilers fold 0.0/0.0-style expressions
#define NAN u_nan
#define INF u_inf
bool tru(float v){return v<0.0||v>0.0;}
float ch(float v){return v>0.0?(v<255.0?floor(v):255.0):0.0;}
int toI(float v){
  if(!(abs(v)<1e30))return 0;
  v=trunc(v);
  if(abs(v)<2147483648.0)return int(v);
  float m=v-4294967296.0*floor(v/4294967296.0);
  if(m>=2147483648.0)m-=4294967296.0;
  return int(m);
}
float jsmod(float a,float b){
  float ab=abs(b);
  float s=a<0.0?-1.0:1.0;
  float r=(a-b*trunc(a/b))*s;
  if(r>=ab)r-=ab;
  if(r<0.0)r+=ab;
  return r*s;
}
float jspow(float a,float b){
  if(b==0.0)return 1.0;
  if(b==trunc(b)&&abs(b)<=32.0){
    int n=int(abs(b));float r=1.0;
    for(int i=0;i<32;i++){if(i>=n)break;r*=a;}
    return b<0.0?1.0/r:r;
  }
  if(a==0.0)return b>0.0?0.0:INF;
  float r=pow(abs(a),b);
  if(a<0.0){if(b!=trunc(b))return NAN;return mod(b,2.0)==1.0?-r:r;}
  return r;
}
float jssqrt(float v){return v<0.0?NAN:sqrt(v);}
float jslog(float v){return v<0.0?NAN:v==0.0?-INF:log(v);}
float jslog2(float v){return v<0.0?NAN:v==0.0?-INF:log2(v);}
float jslog10(float v){return jslog(v)*0.4342944819032518;}
float jslog1p(float v){return jslog(1.0+v);}
float jsexpm1(float v){return exp(v)-1.0;}
float jscbrt(float v){return v==0.0?0.0:sign(v)*pow(abs(v),1.0/3.0);}
float jsround(float v){return floor(v+0.5);}
float jsatan2(float y,float x){return x==0.0&&y==0.0?0.0:atan(y,x);}
`

const VERTEX = `#version 300 es
void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`

// Formula -> fragment shader source. Throws on anything unsupported.
export const toGLSL = (formula: string): string => {
  const parts = formula.split(';').map(s => s.trim()).filter(Boolean).slice(0, 3)
  if (!parts.length) throw new Error('empty formula')
  const nodes = parts.map(p => new Parser(tokenize(p)).parse())
  const chan = (n?: Node) => !n ? '0.0' : n.kind === 'b' ? `(${n.code}?255.0:0.0)` : `ch(${F(n)})`
  const out = nodes.length > 1
    ? `o=vec4(${chan(nodes[0])},${chan(nodes[1])},${chan(nodes[2])},255.0)/255.0;`
    : `o=${B(nodes[0])}?u_on:vec4(0.0);`
  return `${PRELUDE}void main(){
float p1=u_p1,p2=u_p2,p3=u_p3,p4=u_p4,p5=u_p5,p6=u_p6,p7=u_p7,p8=u_p8,p9=u_p9;
float h=u_size*0.5;
float x=floor(gl_FragCoord.x)-h;
float y=(u_size-1.0-floor(gl_FragCoord.y))-h;
${out}
}`
}

// ---- one shared WebGL2 context for every renderer on the page (browsers cap live contexts) ----

type Program = { program: WebGLProgram; loc: Record<string, WebGLUniformLocation | null> }

let gl: WebGL2RenderingContext | null | undefined
let glCanvas: HTMLCanvasElement
let vertexShader: WebGLShader | null = null
const programs = new Map<string, Program | null>()
const UNIFORMS = ['t', 'u_p1', 'u_p2', 'u_p3', 'u_p4', 'u_p5', 'u_p6', 'u_p7', 'u_p8', 'u_p9', 'u_nan', 'u_inf', 'u_size', 'u_on']

const context = (): WebGL2RenderingContext | null => {
  if (gl !== undefined) return gl
  try {
    glCanvas = document.createElement('canvas')
    gl = glCanvas.getContext('webgl2', {
      preserveDrawingBuffer: true, antialias: false, depth: false, stencil: false,
    })
    glCanvas.addEventListener('webglcontextlost', e => {
      e.preventDefault()
      gl = null // stay on CPU for the rest of the session
      programs.clear()
    })
  } catch {
    gl = null
  }
  return gl
}

const shader = (gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null => {
  const s = gl.createShader(type)!
  gl.shaderSource(s, src)
  gl.compileShader(s)
  if (gl.getShaderParameter(s, gl.COMPILE_STATUS)) return s
  console.warn('shader compile failed', gl.getShaderInfoLog(s))
  gl.deleteShader(s)
  return null
}

const program = (gl: WebGL2RenderingContext, formula: string): Program | null => {
  if (programs.has(formula)) return programs.get(formula)!
  let result: Program | null = null
  try {
    vertexShader ??= shader(gl, gl.VERTEX_SHADER, VERTEX)
    const fs = shader(gl, gl.FRAGMENT_SHADER, toGLSL(formula))
    if (vertexShader && fs) {
      const p = gl.createProgram()!
      gl.attachShader(p, vertexShader)
      gl.attachShader(p, fs)
      gl.linkProgram(p)
      gl.deleteShader(fs)
      if (gl.getProgramParameter(p, gl.LINK_STATUS)) {
        result = { program: p, loc: Object.fromEntries(UNIFORMS.map(u => [u, gl.getUniformLocation(p, u)])) }
      } else {
        gl.deleteProgram(p)
      }
    }
  } catch {
    // unsupported construct or syntax error -> CPU path decides
  }
  programs.set(formula, result)
  return result
}

export type GLRenderer = (ctx: CanvasRenderingContext2D, t: number, params: number[], on: [number, number, number, number]) => void

// Returns a renderer drawing into the given 2D canvas, or null if the GPU path can't handle it.
export const compileGL = (formula: string, size: number): GLRenderer | null => {
  const g = context()
  if (!g) return null
  const prog = program(g, formula)
  if (!prog) return null
  const { loc } = prog

  return (ctx, t, params, [r, gr, bl, a]) => {
    if (gl !== g) return // context lost mid-animation; next draw() goes CPU
    if (glCanvas.width !== size) glCanvas.width = glCanvas.height = size
    g.viewport(0, 0, size, size)
    g.useProgram(prog.program)
    g.uniform1f(loc.t, t)
    for (let i = 0; i < 9; i++) g.uniform1f(loc[`u_p${i + 1}`], params[i] ?? NaN) // missing param = undefined -> NaN, like JS
    g.uniform1f(loc.u_nan, NaN)
    g.uniform1f(loc.u_inf, Infinity)
    g.uniform1f(loc.u_size, size)
    const al = a / 255 // premultiplied alpha
    g.uniform4f(loc.u_on, r / 255 * al, gr / 255 * al, bl / 255 * al, al)
    g.drawArrays(g.TRIANGLES, 0, 3)
    ctx.clearRect(0, 0, size, size)
    ctx.drawImage(glCanvas, 0, 0)
  }
}
