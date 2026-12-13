/**
 * 图片卡片渲染（纯 @napi-rs/canvas，无浏览器）
 *
 * 设计（2026-12-13 改版，按用户要求）：
 * - 背景偏绿；左上角 CW Logo；右侧三行（CW FLIGHT PLATFORM / 气象查询 / 更新时间）
 * - METAR、TAF 各一个方角框：先原文，再释义分析
 * - 底部居中版权行
 */

import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas'

export const CARD_WIDTH = 1000
const SCALE = 2
const PAD_X = 40
const BRAND_H = 150

const F = {
  brand: 30,
  title: 34,
  sub: 21,
  panelTitle: 26,
  label: 21,
  value: 22,
  mono: 22,
  panelTag: 20,
  footer: 19
}

const C = {
  bg: '#e8f4ec',
  panel: '#ffffff',
  panelBorder: '#cfe3d8',
  brand: '#0f3d2e',
  accent: '#1f8a70',
  muted: '#6b8f7f',
  text: '#17332a',
  monoBg: '#f3f8f5',
  monoText: '#12332a',
  divider: '#e0ece5'
}

// ---------- 字体 ----------
let fontsReady = false
function ensureFonts() {
  if (fontsReady) return
  const list = [
    ['C:\\Windows\\Fonts\\msyh.ttc', 'YaHei'],
    ['C:\\Windows\\Fonts\\msyhbd.ttc', 'YaHeiBold'],
    ['C:\\Windows\\Fonts\\consola.ttf', 'Mono'],
    ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', 'YaHei'],
    ['/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', 'YaHei'],
    ['/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', 'Mono']
  ]
  for (const [file, family] of list) {
    try {
      if (fs.existsSync(file)) GlobalFonts.registerFromPath(file, family)
    } catch {
      /* 单个字体失败不影响其余 */
    }
  }
  fontsReady = true
}

const sans = (size, bold = false) => `${bold ? 'bold ' : ''}${size}px YaHeiBold, YaHei, sans-serif`
const monof = (size) => `${size}px Mono, Consolas, monospace`

// ---------- 折行 ----------
function wrapByWidth(ctx, text, maxWidth) {
  const out = []
  for (const paragraph of String(text).split('\n')) {
    if (paragraph === '') { out.push(''); continue }
    let line = ''
    for (const ch of paragraph) {
      const test = line + ch
      if (ctx.measureText(test).width > maxWidth && line !== '') { out.push(line); line = ch }
      else line = test
    }
    if (line !== '') out.push(line)
  }
  return out
}

/** 报文按空格 token 折行，不劈开单个报元素 */
function wrapByTokens(ctx, text, maxWidth) {
  const out = []
  for (const paragraph of String(text).split('\n')) {
    if (paragraph.trim() === '') { out.push(''); continue }
    const tokens = paragraph.trim().split(/\s+/)
    let line = ''
    for (const token of tokens) {
      const candidate = line ? `${line} ${token}` : token
      if (ctx.measureText(candidate).width <= maxWidth) { line = candidate; continue }
      if (line) out.push(line)
      if (ctx.measureText(token).width > maxWidth) {
        let chunk = ''
        for (const ch of token) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) { out.push(chunk); chunk = ch }
          else chunk += ch
        }
        line = chunk
      } else line = token
    }
    if (line) out.push(line)
  }
  return out
}

/** 释义文本折行：优先在空格/；/，处断，且不把数字串劈开 */
function wrapSmart(ctx, text, maxWidth) {
  // 空格换成不换行空格，避免折行逻辑吞掉 "1016 hPa" 里的空格
  const src = String(text).replace(/ /g, '\u00A0')
  const out = []
  for (const paragraph of src.split('\n')) {
    if (paragraph === '') { out.push(''); continue }
    // 先按「分号 / 中文逗号」切块，保留分隔符
    const chunks = paragraph.match(/[^；，]+[；，]?/g) || [paragraph]
    let line = ''
    for (const chunk of chunks) {
      const candidate = line + chunk
      if (ctx.measureText(candidate).width <= maxWidth) { line = candidate; continue }
      if (line) out.push(line)
      // 块本身超宽：按宽度切，但保持数字/字母串完整
      if (ctx.measureText(chunk).width > maxWidth) {
        const parts = chunk.match(/[A-Za-z0-9./°℃%\u00A0]+|\s+|./gu) || [chunk]
        let cur = ''
        for (const part of parts) {
          if (ctx.measureText(cur + part).width > maxWidth && cur) { out.push(cur); cur = part }
          else cur += part
        }
        line = cur
      } else {
        line = chunk
      }
    }
    if (line) out.push(line)
  }
  return out
}

// ---------- Logo：把白底抠成透明 ----------
let logoCache = null
const LOGO_PATH = path.join(process.cwd(), 'assets', 'cw-logo.png')

async function getLogo() {
  if (logoCache) return logoCache
  if (!fs.existsSync(LOGO_PATH)) return null
  const img = await loadImage(LOGO_PATH)
  const off = createCanvas(img.width, img.height)
  const octx = off.getContext('2d')
  octx.drawImage(img, 0, 0)
  const data = octx.getImageData(0, 0, img.width, img.height)
  const px = data.data
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2]
    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    // 高亮度 + 低饱和 → 视为白底，按亮度渐隐
    if (max > 226 && max - min < 26) {
      const k = Math.min(1, (max - 226) / 29)
      px[i + 3] = Math.round(px[i + 3] * (1 - k))
    }
  }
  octx.putImageData(data, 0, 0)
  logoCache = off
  return off
}

// ---------- 卡片数据 → 布局 ----------
/**
 * @param {object} card
 * @param {string} card.icao
 * @param {string} [card.airportName]
 * @param {string} card.updatedAt      更新时间文案（不含"更新于"）
 * @param {object} card.metar          parseMetar 结果
 * @param {object} [card.taf]          parseTaf 结果
 * @returns {Promise<Buffer>} PNG
 */
export async function renderWeatherCard(card) {
  ensureFonts()

  const maxW = CARD_WIDTH - PAD_X * 2
  const panelInnerW = maxW - 56

  // 量测上下文
  const mCanvas = createCanvas(CARD_WIDTH * SCALE, 10)
  const mc = mCanvas.getContext('2d')

  // ---- 预排版 ----
  const panels = []
  const makePanel = (tag, raw, rows) => {
    mc.font = monof(F.mono)
    const rawLines = wrapByTokens(mc, raw || '（无报文）', panelInnerW - 32)
    const rawH = rawLines.length * F.mono * 1.6 + 28

    mc.font = sans(F.value)
    const measureRows = rows.map(r => {
      const lines = wrapSmart(mc, r.value || '—', panelInnerW - 190)
      return { label: r.label, lines, h: Math.max(38, lines.length * F.value * 1.5 + 8) }
    })
    const rowsH = measureRows.reduce((a, b) => a + b.h, 0)

    const h = 56 + 20 + rawH + 10 + rowsH + 24
    panels.push({ tag, rawLines, rawH, rows: measureRows, rowsH, h })
    return h
  }

  const brandTitle = card.icao
  makePanel(
    'METAR · 实况报文',
    card.metar?.raw,
    card.metar?.rows || []
  )
  if (card.taf?.raw) {
    makePanel('TAF · 机场预报', card.taf.raw, card.taf.rows || [])
  }

  const panelsH = panels.reduce((a, p) => a + p.h, 0) + (panels.length - 1) * 32
  const footerH = 96
  const totalH = PAD_X + BRAND_H + 28 + panelsH + footerH

  // ---- 正式绘制 ----
  const canvas = createCanvas(CARD_WIDTH * SCALE, Math.ceil(totalH) * SCALE)
  const ctx = canvas.getContext('2d')
  ctx.scale(SCALE, SCALE)

  // 背景
  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, CARD_WIDTH, totalH)

  // ---- 品牌区 ----
  const logo = await getLogo()
  const logoH = 118
  let textX = PAD_X
  if (logo) {
    const ratio = logo.width / logo.height
    const logoW = logoH * ratio
    ctx.drawImage(logo, PAD_X, PAD_X + 6, logoW, logoH)
    textX = PAD_X + logoW + 30
  }

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = C.brand
  ctx.font = sans(F.brand, true)
  ctx.fillText('CW FLIGHT PLATFORM', textX, PAD_X + 40)

  ctx.fillStyle = C.accent
  ctx.font = sans(F.title, true)
  ctx.fillText('气象查询', textX, PAD_X + 88)

  ctx.fillStyle = C.muted
  ctx.font = sans(F.sub)
  ctx.fillText(`更新于 ${card.updatedAt}`, textX, PAD_X + 122)

  // 右上角机场标识
  ctx.textAlign = 'right'
  ctx.fillStyle = C.brand
  ctx.font = sans(40, true)
  ctx.fillText(brandTitle || '', CARD_WIDTH - PAD_X, PAD_X + 62)
  if (card.airportName) {
    ctx.fillStyle = C.muted
    ctx.font = sans(18)
    const nm = card.airportName.length > 34 ? card.airportName.slice(0, 34) + '…' : card.airportName
    ctx.fillText(nm, CARD_WIDTH - PAD_X, PAD_X + 92)
  }
  ctx.textAlign = 'left'

  // ---- 面板 ----
  let y = PAD_X + BRAND_H + 28
  for (const p of panels) {
    drawPanel(ctx, PAD_X, y, maxW, p, panelInnerW)
    y += p.h + 32
  }

  // ---- 页脚 ----
  ctx.textAlign = 'center'
  ctx.fillStyle = C.muted
  ctx.font = sans(F.footer)
  ctx.fillText(
    'Copyright © 2026 CWFLY by Tearsvow. All rights reserved.',
    CARD_WIDTH / 2,
    totalH - 44
  )
  ctx.textAlign = 'left'

  return canvas.encode('png')
}

function drawPanel(ctx, x, y, w, panel, innerW) {
  // 方角白底 + 细边框（无圆角）
  ctx.fillStyle = C.panel
  ctx.fillRect(x, y, w, panel.h)
  ctx.strokeStyle = C.panelBorder
  ctx.lineWidth = 1
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, panel.h - 1)

  // 标题条
  ctx.fillStyle = C.accent
  ctx.fillRect(x, y, 6, 44)
  ctx.fillStyle = C.brand
  ctx.font = sans(F.panelTitle, true)
  ctx.fillText(panel.tag, x + 24, y + 32)

  // 原文框（方角、浅底）
  const rawY = y + 56
  ctx.fillStyle = C.monoBg
  ctx.fillRect(x + 24, rawY, innerW, panel.rawH)
  ctx.fillStyle = C.monoText
  ctx.font = monof(F.mono)
  let ly = rawY + 30
  for (const line of panel.rawLines) {
    ctx.fillText(line, x + 24 + 16, ly)
    ly += F.mono * 1.6
  }

  // 释义行
  let ry = rawY + panel.rawH + 14
  for (const row of panel.rows) {
    ctx.strokeStyle = C.divider
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.moveTo(x + 24, ry)
    ctx.lineTo(x + 24 + innerW, ry)
    ctx.stroke()

    ctx.fillStyle = C.muted
    ctx.font = sans(F.label)
    ctx.fillText(row.label, x + 24, ry + 26)

    ctx.fillStyle = C.text
    ctx.font = sans(F.value)
    let vx = x + 24 + 158
    let vy = ry + 26
    for (const line of row.lines) {
      ctx.fillText(line, vx, vy)
      vy += F.value * 1.5
    }
    ry += row.h
  }
}

// =============================================================
// 在线状态卡片
// =============================================================

const ONLINE_WIDTH = 1320
const O = {
  pad: 32,
  tableX: 24,
  brandH: 86,
  logoH: 64,
  brandFont: 17,
  brandSubFont: 11,
  sectionTitleH: 32,
  sectionTitleFont: 14,
  tableHeadH: 24,
  rowH: 24,
  // 输出图是 2x，所以 CSS 11px = 图片里 22px
  rowFont: 11,
  headFont: 10,
  lineH: 15,
  zebra: '#f3f5f6',
  statLabelFont: 12,
  statNumFont: 22,
  footerFont: 11,
  emptyH: 44,
  gap: 12
}

/** 等宽表格列（weight 按比例分配可用宽度） */
function tableColumns(columns, contentW) {
  const totalWeight = columns.reduce((a, c) => a + c.weight, 0)
  let cursor = 0
  return columns.map((c) => {
    const w = (c.weight / totalWeight) * contentW
    const col = { ...c, w, x: cursor }
    cursor += w
    return col
  })
}

function fitText(ctx, text, maxWidth) {
  const s = String(text ?? '')
  if (!s) return ''
  if (ctx.measureText(s).width <= maxWidth) return s
  let out = ''
  for (const ch of s) {
    if (ctx.measureText(out + ch + '…').width > maxWidth) break
    out += ch
  }
  return out ? out + '…' : '…'
}

/** 需要换行的列（wrap:true）：优先按单词折行，超长单词再按字符切 */
function wrapCell(ctx, text, maxWidth) {
  const s = String(text ?? '')
  if (!s) return ['']
  if (ctx.measureText(s).width <= maxWidth) return [s]

  const lines = []
  const words = s.split(/(\s+)/).filter((w) => w !== '')
  let line = ''
  const pushWord = (word) => {
    if (ctx.measureText(line + word).width <= maxWidth) {
      line += word
      return
    }
    if (line.trim()) lines.push(line.trimEnd())
    line = ''
    if (ctx.measureText(word).width <= maxWidth) {
      line = word.trimStart()
      return
    }
    // 单词本身超宽：按字符硬切
    for (const ch of word) {
      if (ctx.measureText(line + ch).width > maxWidth && line) {
        lines.push(line)
        line = ''
      }
      line += ch
    }
  }
  for (const w of words) pushWord(w)
  if (line.trim()) lines.push(line.trimEnd())
  return lines.length ? lines : ['']
}

/**
 * 量测一个表格区块：自动行高（wrap 列折行），返回高度与每行行高
 */
function measureSection(ctx, columns, rows, contentW) {
  const cols = tableColumns(columns, contentW)
  ctx.font = sans(O.rowFont)
  const rowHeights = rows.map((cells) => {
    let maxLines = 1
    for (let i = 0; i < cols.length; i++) {
      const cell = cells[i]
      const text = typeof cell === 'object' && cell !== null ? cell.text : cell
      // 所有列都折行：宁可加高行，也不让任何文字被省略
      const lines = wrapCell(ctx, text, cols[i].w - 16).length
      if (lines > maxLines) maxLines = lines
    }
    return Math.max(O.rowH, maxLines * O.lineH + 8)
  })
  const bodyH = rows.length ? rowHeights.reduce((a, b) => a + b, 0) : O.emptyH
  return {
    cols,
    rowHeights,
    bodyH,
    h: O.sectionTitleH + O.tableHeadH + bodyH + 14
  }
}

/**
 * 画一个表格区块（无边框线）
 * @returns {number} 区块高度
 */
function drawTableSection(ctx, x, y, w, title, measured, rows, opts = {}) {
  const { cols, rowHeights, h } = measured

  // 面板底
  ctx.fillStyle = C.panel
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = C.panelBorder
  ctx.lineWidth = 1
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)

  // 标题（左侧竖条 + 文字）
  ctx.fillStyle = C.accent
  ctx.fillRect(x + O.pad, y + 13, 4, 18)
  ctx.fillStyle = C.brand
  ctx.font = sans(O.sectionTitleFont, true)
  ctx.fillText(title, x + O.pad + 12, y + 29)

  // 表头：纯白底 + 深绿字，整体居中
  const headY = y + O.sectionTitleH
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(x, headY, w, O.tableHeadH)
  ctx.fillStyle = '#0f5f4a'
  ctx.font = sans(O.headFont, true)
  const textY = headY + O.tableHeadH / 2 + O.headFont / 2 - 1
  ctx.textAlign = 'center'
  for (const col of cols) {
    ctx.fillText(col.title, x + O.tableX + col.x + col.w / 2, textY)
  }
  ctx.textAlign = 'left'
  // 表头下方一条强调线
  ctx.fillStyle = C.accent
  ctx.fillRect(x, headY + O.tableHeadH - 1.5, w, 1.5)

  // 表体
  const bodyY = headY + O.tableHeadH
  if (rows.length === 0) {
    ctx.fillStyle = C.muted
    ctx.font = sans(O.rowFont)
    ctx.textAlign = 'center'
    ctx.fillText(opts.emptyText || '暂无数据', x + w / 2, bodyY + 38)
    ctx.textAlign = 'left'
    return h
  }

  ctx.font = sans(O.rowFont)
  ctx.textAlign = 'center'
  let cursorY = bodyY
  rows.forEach((cells, i) => {
    const rowH = rowHeights[i]
    // 斑马纹替代网格线：一行隔一行浅底，信息之间自然区分
    if (i % 2 === 1) {
      ctx.fillStyle = O.zebra
      ctx.fillRect(x, cursorY, w, rowH)
    }
    for (let ci = 0; ci < cols.length; ci++) {
      const col = cols[ci]
      const cell = cells[ci]
      const value = typeof cell === 'object' && cell !== null ? cell.text : cell
      const color = (typeof cell === 'object' && cell !== null && cell.color) || C.text
      if (!value) continue
      ctx.fillStyle = color
      const lines = wrapCell(ctx, value, col.w - 16)
      // 多行时整体在行内垂直居中
      const blockH = lines.length * O.lineH
      let ly = cursorY + (rowH - blockH) / 2 + O.lineH - 4
      for (const line of lines) {
        ctx.fillText(line, x + O.tableX + col.x + col.w / 2, ly)
        ly += O.lineH
      }
    }
    cursorY += rowH
  })
  ctx.textAlign = 'left'

  return h
}

/**
 * /在线状态 图片卡片
 * @param {object} data
 * @param {string} data.updatedAt
 * @param {number} data.total
 * @param {Array}  data.pilots
 * @param {Array}  data.controllers
 * @param {Array}  data.atis
 */
export async function renderOnlineCard(data) {
  ensureFonts()
  const { updatedAt = '', pilots = [], controllers = [], atis = [] } = data || {}
  const total = data?.total ?? pilots.length + controllers.length
  const W = ONLINE_WIDTH
  const panelW = W - O.pad * 2          // 面板宽度
  const innerW = panelW - O.pad * 2     // 面板内可排版宽度（左右各留 pad）

  const pilotCols = [
    { title: '飞行员', weight: 0.8 },
    { title: '呼号', weight: 1.05 },
    { title: '机型', weight: 3.3 },
    { title: '起飞机场', weight: 0.95 },
    { title: '目的地机场', weight: 1.0 },
    { title: '速度', weight: 0.9 },
    { title: '高度', weight: 1.1 },
    { title: '应答机', weight: 0.8 }
  ]
  const controllerCols = [
    { title: '管制员', weight: 0.85 },
    { title: '呼号', weight: 1.05 },
    { title: '姓名', weight: 1.05 },
    { title: '频率', weight: 0.95 },
    { title: '信息', weight: 2.9, wrap: true },
    { title: '关闭时间', weight: 1.0 },
    { title: '在线状态', weight: 0.95 }
  ]
  const atisCols = [
    { title: '呼号', weight: 1.1 },
    { title: '频率', weight: 0.9 },
    { title: '信息', weight: 6.0, wrap: true }
  ]

  // 「未提交」「-」「N/A」都按空处理 —— 没交飞行计划就不显示
  const blank = (v) => {
    const s = String(v ?? '').trim()
    if (!s || s === '未提交' || s === '-' || s === 'N/A' || s === 'NA') return ''
    return s
  }
  const numText = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? '' : String(Math.round(Number(v))))

  const pilotRows = pilots.map((p) => {
    const plan = p.plan || p.flightplan || {}
    const squawk = p.transponder ? String(p.transponder).padStart(4, '0') : ''
    const gs = numText(p.groundspeed)
    const alt = numText(p.altitude)
    return [
      p.cid || '',
      p.callsign || '',
      blank(p.aircraft) || blank(plan.aircraft),
      blank(plan.depairport),
      blank(plan.destairport),
      gs ? `${gs} 节` : '',
      alt ? `${alt} 英尺` : '',
      squawk === '7700' ? { text: squawk, color: '#c62828' } : squawk
    ]
  })

  const hhmm = (ts) => {
    if (!ts) return '暂无'
    const ms = Number(ts) > 1e12 ? Number(ts) : Number(ts) * 1000
    const d = new Date(ms)
    if (Number.isNaN(d.getTime())) return '暂无'
    const p2 = (n) => String(n).padStart(2, '0')
    return `${p2(d.getHours())}:${p2(d.getMinutes())}`
  }

  const controllerRows = controllers.map((c) => [
    c.cid || '',
    c.callsign || '',
    c.realname || '',
    c.frequency ? (Number(c.frequency) / 1000).toFixed(3) : '',
    c.info || c.atis || '',
    hhmm(c.closetime),
    c.onBreak ? { text: '离开', color: '#c62828' } : '在线'
  ])

  const atisRows = atis.map((a) => [
    a.callsign || '',
    a.frequency ? (Number(a.frequency) / 1000).toFixed(3) : '',
    a.info || a.atis || ''
  ])

  const sections = [
    { title: '在线飞行员', columns: pilotCols, rows: pilotRows, emptyText: '无在线飞行员' },
    { title: '在线管制员', columns: controllerCols, rows: controllerRows, emptyText: '暂无在线管制员' },
    { title: '在线 ATIS', columns: atisCols, rows: atisRows, emptyText: '暂无在线 ATIS' }
  ]

  // 先在临时画布上量行高（自动折行会改变行高）
  const measureCanvas = createCanvas(W * SCALE, 10)
  const mc = measureCanvas.getContext('2d')
  for (const s of sections) {
    s.measured = measureSection(mc, s.columns, s.rows, innerW)
  }

  const statsH = 70
  const footerH = 86
  const totalH =
    O.pad + O.brandH + 20 + statsH + 22 +
    sections.reduce((a, s) => a + s.measured.h, 0) +
    (sections.length - 1) * O.gap + footerH

  const canvas = createCanvas(W * SCALE, Math.ceil(totalH) * SCALE)
  const ctx = canvas.getContext('2d')
  ctx.scale(SCALE, SCALE)

  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, W, totalH)

  // ---- 品牌区：logo + 两行（品牌 / 更新时间） ----
  const logo = await getLogo()
  let textX = O.pad
  const logoY = O.pad + 4
  if (logo) {
    const ratio = logo.width / logo.height
    const logoW = O.logoH * ratio
    ctx.drawImage(logo, O.pad, logoY, logoW, O.logoH)
    textX = O.pad + logoW + 24
  }
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = C.brand
  ctx.font = sans(O.brandFont, true)
  ctx.fillText('CW FLIGHT PLATFORM', textX, logoY + 28)
  ctx.fillStyle = C.muted
  ctx.font = sans(O.brandSubFont)
  ctx.fillText(`更新于 ${updatedAt}`, textX, logoY + 58)

  // ---- 统计条（三块） ----
  const statY = O.pad + O.brandH + 20
  const stats = [
    { label: '当前在线', value: total },
    { label: '在线飞行员', value: pilots.length },
    { label: '在线管制员', value: controllers.length }
  ]
  const statGap = 20
  const statW = (panelW - statGap * (stats.length - 1)) / stats.length
  stats.forEach((s, i) => {
    const sx = O.pad + i * (statW + statGap)
    ctx.fillStyle = C.panel
    ctx.fillRect(sx, statY, statW, statsH)
    ctx.strokeStyle = C.panelBorder
    ctx.lineWidth = 1
    ctx.strokeRect(sx + 0.5, statY + 0.5, statW - 1, statsH - 1)

    ctx.fillStyle = C.muted
    ctx.font = sans(O.statLabelFont)
    ctx.fillText(s.label, sx + 16, statY + 22)

    ctx.fillStyle = C.accent
    ctx.font = sans(O.statNumFont, true)
    ctx.fillText(String(s.value), sx + 16, statY + 54)
  })

  // ---- 三个表格模块 ----
  let y = statY + statsH + 22
  for (const s of sections) {
    drawTableSection(ctx, O.pad, y, panelW, s.title, s.measured, s.rows, { emptyText: s.emptyText })
    y += s.measured.h + O.gap
  }

  // ---- 页脚 ----
  ctx.textAlign = 'center'
  ctx.fillStyle = C.muted
  ctx.font = sans(O.footerFont)
  ctx.fillText('Copyright © 2026 CWFLY by Tearsvow. All rights reserved.', W / 2, totalH - 34)
  ctx.textAlign = 'left'

  return canvas.encode('png')
}

// ---------- 缓存 ----------
const CACHE_DIR = path.join(process.cwd(), '.cache', 'render')

export async function renderWithCache(card, renderer = renderWeatherCard) {
  const key = crypto
    .createHash('sha1')
    .update(renderer.name || 'render')
    .update(JSON.stringify(card))
    .digest('hex')
  const file = path.join(CACHE_DIR, `${key}.png`)
  if (fs.existsSync(file)) return fs.readFileSync(file)
  const png = await renderer(card)
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true })
    fs.writeFileSync(file, png)
  } catch {
    /* 缓存失败不影响发送 */
  }
  return png
}

/** /在线状态 卡片（带缓存） */
export async function renderOnlineWithCache(data) {
  return renderWithCache(data, renderOnlineCard)
}
