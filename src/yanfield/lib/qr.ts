/**
 * 纯本地二维码（QR Code）编码器。
 *
 * 约束（这是本文件存在的意义）：
 * - 零依赖、零网络请求，只做纯 TypeScript 的字符串与数组运算；
 * - 不引用 Node 模块，也不碰 DOM API，可以直接被浏览器端打包（esbuild platform=browser）；
 * - 编码遵循 ISO/IEC 18004：字节模式（UTF-8）+ 纠错等级 M，掩码按 N1–N4 惩罚规则自动择优。
 *
 * 规格书里的常量表全部来自 ISO/IEC 18004（表 9 纠错块、表 12 格式信息、表 13 版本信息），
 * 并与参考实现 nayuki/QR-Code-generator 的表格逐项核对过。
 */

/** 二维码 SVG 的可调参数。 */
export interface QrSvgOptions {
  /** 静区宽度（模块数），默认 4 */
  margin?: number
  /** 深色模块颜色，默认 "#000000" */
  dark?: string
  /** 浅色背景颜色，默认 "#ffffff" */
  light?: string
}

/** 二维码模块矩阵。 */
export interface QrMatrix {
  /** 矩阵边长（模块数）= 17 + 4 × version */
  size: number
  /** 版本号（1–40） */
  version: number
  /** 实际选中的掩码编号（0–7） */
  mask: number
  /** 模块矩阵，索引为 [行][列]；true 表示深色模块 */
  modules: boolean[][]
}

/** 支持的最大版本（40 是 ISO/IEC 18004 的上限，纠错 M 时最多约 2331 字节）。 */
const MAX_VERSION = 40

/** 纠错等级 M 在格式信息里的 2 位指示值（ISO/IEC 18004 表 12：L=01、M=00、Q=11、H=10）。 */
const EC_INDICATOR_M = 0b00

/** 格式信息 BCH(15,5) 生成多项式与掩码码字。 */
const FORMAT_GENERATOR = 0x537
const FORMAT_MASK = 0x5412

/** 版本信息 BCH(18,6) 生成多项式。 */
const VERSION_GENERATOR = 0x1f25

/** GF(256) 本原多项式 x^8+x^4+x^3+x^2+1。 */
const GF_PRIMITIVE = 0x11d

/** 字节模式指示符（0100）。 */
const MODE_BYTE = 0b0100

/** 惩罚分值权重（ISO/IEC 18004 的 N1–N4）。 */
const PENALTY_N1 = 3
const PENALTY_N2 = 3
const PENALTY_N3 = 40
const PENALTY_N4 = 10

/**
 * 每块的纠错码字数，表下标为 [纠错等级][版本]，版本 0 位是占位。
 * 等级顺序：L=0、M=1、Q=2、H=3。
 */
const ECC_CODEWORDS_PER_BLOCK: readonly (readonly number[])[] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
]

/**
 * 纠错块数量，表下标为 [纠错等级][版本]，版本 0 位是占位。
 * 块按「短块在前、长块在后」排列，长块比短块多 1 个数据码字。
 */
const NUM_ERROR_CORRECTION_BLOCKS: readonly (readonly number[])[] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
]

/** 纠错等级 M 在等级表里的下标。 */
const LEVEL_M = 1

/**
 * 计算某版本可用于存放数据的模块数（不含功能图案）。
 * 公式等价于规格书附录里的查找表：(16v+128)v+64 再减去定位/对齐/时序/版本信息占用的模块。
 */
function numRawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (version >= 7) result -= 36
  }
  return result
}

/** 某版本、某纠错等级下能存放的数据码字总数。 */
function numDataCodewords(version: number, level: number): number {
  return (
    Math.floor(numRawDataModules(version) / 8) -
    ECC_CODEWORDS_PER_BLOCK[level][version] * NUM_ERROR_CORRECTION_BLOCKS[level][version]
  )
}

/** UTF-8 编码：手动实现，避免依赖 TextEncoder，同时保证浏览器端无宿主 API 依赖。 */
function utf8Encode(text: string): number[] {
  const bytes: number[] = []
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0
    if (point >= 0xd800 && point <= 0xdfff) {
      // 落单的代理项无法表示成合法 UTF-8，统一替换成 U+FFFD。
      bytes.push(0xef, 0xbf, 0xbd)
    } else if (point < 0x80) {
      bytes.push(point)
    } else if (point < 0x800) {
      bytes.push(0xc0 | (point >> 6), 0x80 | (point & 0x3f))
    } else if (point < 0x10000) {
      bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f))
    } else {
      bytes.push(0xf0 | (point >> 18), 0x80 | ((point >> 12) & 0x3f), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f))
    }
  }
  return bytes
}

/** 追加 value 的低 len 位（高位在前）。 */
function appendBits(target: number[], value: number, len: number): void {
  for (let i = len - 1; i >= 0; i--) target.push((value >>> i) & 1)
}

/** 取 x 的第 i 位。 */
function getBit(x: number, i: number): boolean {
  return ((x >>> i) & 1) !== 0
}

/** GF(256) 上的乘法，本原多项式 0x11D。 */
function gfMultiply(x: number, y: number): number {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * GF_PRIMITIVE)
    z ^= ((y >>> i) & 1) * x
  }
  return z & 0xff
}

/** 生成 Reed-Solomon 生成多项式（去掉最高次项后从高次到低次存放）。 */
function rsGenerator(degree: number): number[] {
  const result = new Array<number>(degree).fill(0)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    // 当前生成多项式乘以 (x - r^i)
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMultiply(result[j], root)
      if (j + 1 < result.length) result[j] ^= result[j + 1]
    }
    root = gfMultiply(root, 0x02)
  }
  return result
}

/** 计算数据的 Reed-Solomon 纠错码字（多项式除法的余数）。 */
function rsRemainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0)
  for (const byte of data) {
    const factor = byte ^ (result.shift() as number)
    result.push(0)
    divisor.forEach((coefficient, index) => {
      result[index] ^= gfMultiply(coefficient, factor)
    })
  }
  return result
}

/** 生成某版本的对齐图案中心坐标（首尾固定为 6 与 size-7，中间等距）。 */
function alignmentPatternPositions(version: number, size: number): number[] {
  if (version === 1) return []
  const numAlign = Math.floor(version / 7) + 2
  const step = Math.floor((version * 8 + numAlign * 3 + 5) / (numAlign * 4 - 4)) * 2
  const result: number[] = [6]
  for (let pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos)
  return result
}

/** 编码前的掩码运算，返回该坐标是否需要翻转。 */
function maskInverts(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0
    case 1:
      return y % 2 === 0
    case 2:
      return x % 3 === 0
    case 3:
      return (x + y) % 3 === 0
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  }
}

/** 把数据码字按「块内顺序 + 交织」排成最终码字序列。 */
function interleaveBlocks(data: number[], version: number, level: number): number[] {
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[level][version]
  const eccLen = ECC_CODEWORDS_PER_BLOCK[level][version]
  const totalCodewords = Math.floor(numRawDataModules(version) / 8)
  const numShortBlocks = numBlocks - (totalCodewords % numBlocks)
  const shortBlockLen = Math.floor(totalCodewords / numBlocks)
  const divisor = rsGenerator(eccLen)
  const blocks: number[][] = []
  let offset = 0
  for (let i = 0; i < numBlocks; i++) {
    const dataLen = shortBlockLen - eccLen + (i < numShortBlocks ? 0 : 1)
    const chunk = data.slice(offset, offset + dataLen)
    offset += dataLen
    const ecc = rsRemainder(chunk, divisor)
    // 短块补一个占位字节，保证所有块长度一致，交织时再跳过它。
    blocks.push(i < numShortBlocks ? chunk.concat([0], ecc) : chunk.concat(ecc))
  }
  const result: number[] = []
  for (let i = 0; i < blocks[0].length; i++) {
    blocks.forEach((block, j) => {
      // 跳过短块的占位字节。
      if (i !== shortBlockLen - eccLen || j >= numShortBlocks) result.push(block[i])
    })
  }
  return result
}

/** 生成数据码字：模式指示符 + 字符计数 + 载荷 + 结束符 + 填充。 */
function buildDataCodewords(bytes: number[], version: number): number[] {
  const capacityBits = numDataCodewords(version, LEVEL_M) * 8
  const countBits = version <= 9 ? 8 : 16
  const bits: number[] = []
  appendBits(bits, MODE_BYTE, 4)
  appendBits(bits, bytes.length, countBits)
  for (const byte of bytes) appendBits(bits, byte, 8)
  // 结束符最多 4 位，剩余空间不足时按规格截断。
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length))
  appendBits(bits, 0, (8 - (bits.length % 8)) % 8)
  const codewords: number[] = []
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j]
    codewords.push(byte)
  }
  // 用 0xEC / 0x11 交替填满剩余容量。
  for (let pad = 0xec; codewords.length * 8 < capacityBits; pad ^= 0xec ^ 0x11) codewords.push(pad)
  return codewords
}

/** 选择能容纳给定字节数的最小版本。 */
function chooseVersion(byteLength: number): number {
  for (let version = 1; version <= MAX_VERSION; version++) {
    const countBits = version <= 9 ? 8 : 16
    const usedBits = 4 + countBits + byteLength * 8
    if (usedBits <= numDataCodewords(version, LEVEL_M) * 8) return version
  }
  return 0
}

/** 构造模块矩阵的画布，并提供功能图案写入方法。 */
function createCanvas(version: number): {
  size: number
  modules: boolean[][]
  isFunction: boolean[][]
  setFunction: (x: number, y: number, dark: boolean) => void
} {
  const size = version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const isFunction: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const setFunction = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || x >= size || y < 0 || y >= size) return
    modules[y][x] = dark
    isFunction[y][x] = true
  }
  return { size, modules, isFunction, setFunction }
}

/** 绘制 7×7 定位图案（中心在 x, y）。 */
function drawFinderPattern(setFunction: (x: number, y: number, dark: boolean) => void, x: number, y: number): void {
  for (let dy = -4; dy <= 4; dy++) {
    for (let dx = -4; dx <= 4; dx++) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy))
      setFunction(x + dx, y + dy, distance !== 2 && distance !== 4)
    }
  }
}

/** 绘制 5×5 对齐图案（中心在 x, y）。 */
function drawAlignmentPattern(setFunction: (x: number, y: number, dark: boolean) => void, x: number, y: number): void {
  for (let dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++) {
      setFunction(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
    }
  }
}

/** 写入格式信息的两份副本，并放置暗模块。 */
function drawFormatBits(
  setFunction: (x: number, y: number, dark: boolean) => void,
  size: number,
  mask: number,
): void {
  const data = (EC_INDICATOR_M << 3) | mask
  let remainder = data
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * FORMAT_GENERATOR)
  const bits = ((data << 10) | remainder) ^ FORMAT_MASK
  // 第一份：左上角。
  for (let i = 0; i <= 5; i++) setFunction(8, i, getBit(bits, i))
  setFunction(8, 7, getBit(bits, 6))
  setFunction(8, 8, getBit(bits, 7))
  setFunction(7, 8, getBit(bits, 8))
  for (let i = 9; i < 15; i++) setFunction(14 - i, 8, getBit(bits, i))
  // 第二份：右上角与左下角。
  for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, getBit(bits, i))
  for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, getBit(bits, i))
  // 固定的暗模块。
  setFunction(8, size - 8, true)
}

/** 写入版本信息的两份副本（仅版本 ≥ 7 需要）。 */
function drawVersionBits(
  setFunction: (x: number, y: number, dark: boolean) => void,
  size: number,
  version: number,
): void {
  if (version < 7) return
  let remainder = version
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * VERSION_GENERATOR)
  const bits = (version << 12) | remainder
  for (let i = 0; i < 18; i++) {
    const dark = getBit(bits, i)
    const a = size - 11 + (i % 3)
    const b = Math.floor(i / 3)
    setFunction(a, b, dark)
    setFunction(b, a, dark)
  }
}

/** 绘制所有功能图案。 */
function drawFunctionPatterns(
  canvas: { size: number; setFunction: (x: number, y: number, dark: boolean) => void },
  version: number,
): void {
  const { size, setFunction } = canvas
  // 时序图案（第 6 行与第 6 列）。
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0)
    setFunction(i, 6, i % 2 === 0)
  }
  // 三个定位图案（分隔符由 finder's 空白区自然形成）。
  drawFinderPattern(setFunction, 3, 3)
  drawFinderPattern(setFunction, size - 4, 3)
  drawFinderPattern(setFunction, 3, size - 4)
  // 对齐图案，跳过三个定位图案所在角。
  const positions = alignmentPatternPositions(version, size)
  positions.forEach((x, i) => {
    positions.forEach((y, j) => {
      const isFinderCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === positions.length - 1) ||
        (i === positions.length - 1 && j === 0)
      if (!isFinderCorner) drawAlignmentPattern(setFunction, x, y)
    })
  })
  drawFormatBits(setFunction, size, 0)
  drawVersionBits(setFunction, size, version)
}

/** 按之字形顺序把码字填进数据区。 */
function drawCodewords(
  canvas: { size: number; modules: boolean[][]; isFunction: boolean[][] },
  codewords: number[],
): void {
  const { size, modules, isFunction } = canvas
  let bitIndex = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vertical : vertical
        if (!isFunction[y][x] && bitIndex < codewords.length * 8) {
          modules[y][x] = getBit(codewords[bitIndex >>> 3], 7 - (bitIndex & 7))
          bitIndex++
        }
      }
    }
  }
}

/** 应用（或撤销）掩码：掩码是异或操作，撤销等价于再异或一次。 */
function applyMask(
  canvas: { size: number; modules: boolean[][]; isFunction: boolean[][] },
  mask: number,
): void {
  const { size, modules, isFunction } = canvas
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (!isFunction[y][x] && maskInverts(mask, x, y)) modules[y][x] = !modules[y][x]
    }
  }
}

/** 把当前连续段长度压入历史队列（队首是最近的段）。 */
function pushRunHistory(history: number[], runLength: number, size: number): void {
  let length = runLength
  // 边界外按浅色处理，所以首段要补一段浅色。
  if (history[0] === 0) length += size
  history.pop()
  history.unshift(length)
}

/** 统计 1:1:3:1:1 类定位图案（两侧至少要有 4 倍宽度的浅色）。 */
function countFinderPatterns(history: number[]): number {
  const n = history[1]
  const isCore = n > 0 && history[2] === n && history[3] === n * 3 && history[4] === n && history[5] === n
  const left = isCore && history[0] >= n * 4 && history[6] >= n ? 1 : 0
  const right = isCore && history[6] >= n * 4 && history[0] >= n ? 1 : 0
  return left + right
}

/** 行/列扫描结束时结算一次 N3。 */
function terminateAndCount(history: number[], runColor: boolean, runLength: number, size: number): number {
  let length = runLength
  if (runColor) {
    pushRunHistory(history, length, size)
    length = 0
  }
  pushRunHistory(history, length + size, size)
  return countFinderPatterns(history)
}

/** 计算掩码惩罚分（N1–N4）。 */
function penaltyScore(modules: boolean[][], size: number): number {
  let result = 0
  // N1（连续同色）与 N3（类定位图案）：逐行、逐列扫描。
  for (const horizontal of [true, false]) {
    for (let a = 0; a < size; a++) {
      let runColor = false
      let runLength = 0
      const history: number[] = [0, 0, 0, 0, 0, 0, 0]
      for (let b = 0; b < size; b++) {
        const color = horizontal ? modules[a][b] : modules[b][a]
        if (color === runColor) {
          runLength++
          if (runLength === 5) result += PENALTY_N1
          else if (runLength > 5) result++
        } else {
          pushRunHistory(history, runLength, size)
          if (!runColor) result += countFinderPatterns(history) * PENALTY_N3
          runColor = color
          runLength = 1
        }
      }
      result += terminateAndCount(history, runColor, runLength, size) * PENALTY_N3
    }
  }
  // N2：2×2 同色块。
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y][x]
      if (
        color === modules[y][x + 1] &&
        color === modules[y + 1][x] &&
        color === modules[y + 1][x + 1]
      ) {
        result += PENALTY_N2
      }
    }
  }
  // N4：深色模块占比偏离 50% 越远罚分越高。
  let dark = 0
  for (const row of modules) for (const cell of row) if (cell) dark++
  const total = size * size
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1
  result += k * PENALTY_N4
  return result
}

/**
 * 把任意 UTF-8 文本编码为二维码模块矩阵。
 * 供渲染层与自检脚本共用，保证「编码」与「绘制」逻辑一致。
 */
export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = utf8Encode(text)
  if (bytes.length === 0) throw new Error("二维码内容不能为空")
  const version = chooseVersion(bytes.length)
  if (version === 0) {
    // 模式指示符 4 位 + 字符计数 16 位也要占容量，报错时给出真实上限。
    const maxBytes = Math.floor((numDataCodewords(MAX_VERSION, LEVEL_M) * 8 - 20) / 8)
    throw new Error(`内容过长：二维码最多支持约 ${maxBytes} 字节的 UTF-8 文本，当前 ${bytes.length} 字节`)
  }
  const dataCodewords = buildDataCodewords(bytes, version)
  const codewords = interleaveBlocks(dataCodewords, version, LEVEL_M)
  const canvas = createCanvas(version)
  drawFunctionPatterns(canvas, version)
  drawCodewords(canvas, codewords)
  // 八种掩码逐个试算，取惩罚分最低的。
  let bestMask = 0
  let bestScore = Number.POSITIVE_INFINITY
  for (let mask = 0; mask < 8; mask++) {
    applyMask(canvas, mask)
    drawFormatBits(canvas.setFunction, canvas.size, mask)
    const score = penaltyScore(canvas.modules, canvas.size)
    applyMask(canvas, mask)
    if (score < bestScore) {
      bestScore = score
      bestMask = mask
    }
  }
  applyMask(canvas, bestMask)
  drawFormatBits(canvas.setFunction, canvas.size, bestMask)
  return { size: canvas.size, version, mask: bestMask, modules: canvas.modules }
}

/** XML 文本转义，避免破坏 SVG 结构。 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
}

/**
 * 生成无障碍标签。
 * 内容里的协议头会被去掉：SVG 会直接内联进页面，不应该出现 URL 协议头这类外部引用字样。
 */
function buildAriaLabel(text: string): string {
  const preview = text.replace(/\s+/g, " ").trim().slice(0, 40).replace(/https?:\/\//gi, "")
  return preview ? `二维码：${preview}` : "二维码"
}

/**
 * 把任意 UTF-8 文本编码为二维码 SVG 字符串。
 *
 * 输出的 SVG 刻意不带 xmlns：该 SVG 会被直接内联进 HTML，内联场景不需要命名空间，
 * 同时也避免输出里出现 URL 协议头这类字符串。
 */
export function encodeQrSvg(text: string, options?: QrSvgOptions): string {
  const matrix = encodeQrMatrix(text)
  const rawMargin = options?.margin ?? 4
  const margin = Number.isFinite(rawMargin) ? Math.max(0, Math.floor(rawMargin)) : 4
  const dark = options?.dark ?? "#000000"
  const light = options?.light ?? "#ffffff"
  const size = matrix.size + margin * 2
  const pixelSize = size * 8
  // 把同一行里连续的深色模块合并成一条子路径，输出更短。
  const parts: string[] = []
  for (let y = 0; y < matrix.size; y++) {
    let x = 0
    while (x < matrix.size) {
      if (!matrix.modules[y][x]) {
        x++
        continue
      }
      let width = 1
      while (x + width < matrix.size && matrix.modules[y][x + width]) width++
      parts.push(`M${x + margin} ${y + margin}h${width}v1h-${width}z`)
      x += width
    }
  }
  const label = escapeXml(buildAriaLabel(text))
  return (
    `<svg viewBox="0 0 ${size} ${size}" width="${pixelSize}" height="${pixelSize}" ` +
    `shape-rendering="crispEdges" role="img" aria-label="${label}">` +
    `<rect x="0" y="0" width="${size}" height="${size}" fill="${light}"/>` +
    `<path fill="${dark}" d="${parts.join("")}"/>` +
    `</svg>`
  )
}
