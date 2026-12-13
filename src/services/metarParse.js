/**
 * METAR / TAF 报文解析与中文释义
 *
 * 只做「够用」的解析：风、能见度、天气现象、云、温度/露点、气压、趋势组。
 * 数据源无关（aviationweather.gov 的 rawOb/rawTAF、或 CWFLY 后端的文本都适用）。
 */

// ---------- 中文词表 ----------
const WX = {
  MI: '浅', PR: '部分', BC: '散', DR: '低吹', BL: '高吹', SH: '阵', TS: '雷暴',
  FZ: '冻', RA: '雨', SN: '雪', DZ: '毛毛雨', GR: '冰雹', GS: '小冰雹',
  PL: '冰粒', IC: '冰晶', UP: '未知降水', BR: '轻雾', FG: '雾', FU: '烟',
  VA: '火山灰', DU: '浮尘', SA: '沙', HZ: '霾', PY: '浪花', PO: '尘卷',
  SQ: '飑', FC: '漏斗云', SS: '沙暴', DS: '尘暴'
}

const CLOUD_COVER = {
  FEW: '少云', SCT: '疏云', BKN: '多云', OVC: '阴天',
  SKC: '碧空', CLR: '无云', NSC: '无显著云', NCD: '无云'
}

// ---------- 小工具 ----------
const num = (s) => (s === undefined || s === null || s === '' ? null : Number(s))

function mpsOrKt(value, unit) {
  if (value === null) return null
  if (unit === 'MPS') return `${value} 米/秒`
  if (unit === 'KMH') return `${value} 公里/小时`
  return `${value} 节`
}

/** 33002MPS / VRB01MPS / 29012G18KT / 250V050 */
function parseWind(tokens) {
  const out = { dir: null, speed: null, gust: null, unit: null, variable: null, raw: null }
  for (const t of tokens) {
    let m = t.match(/^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS|KMH)$/)
    if (m) {
      out.dir = m[1] === 'VRB' ? 'VRB' : Number(m[1])
      out.speed = Number(m[2])
      out.gust = m[3] ? Number(m[3]) : null
      out.unit = m[4]
      out.raw = t
      continue
    }
    m = t.match(/^(\d{3})V(\d{3})$/)
    if (m) out.variable = [Number(m[1]), Number(m[2])]
  }
  return out
}

function windText(w) {
  if (!w || w.speed === null) return '无数据'
  const dir = w.dir === 'VRB' ? '不定风' : `${w.dir}°`
  const spd = mpsOrKt(w.speed, w.unit)
  const gust = w.gust ? `，阵风 ${mpsOrKt(w.gust, w.unit)}` : ''
  const vari = w.variable ? `（风向在 ${w.variable[0]}°–${w.variable[1]}° 之间摆动）` : ''
  return `${dir} ${spd}${gust}${vari}`
}

/** 9999 / 6000 / 0800 / 10SM / 1/2SM / CAVOK */
function parseVisibility(token) {
  if (!token) return null
  if (token === 'CAVOK') return { type: 'cavok', text: 'CAVOK（能见度 ≥10 km，无重要天气，无低于 1500 m 的云）' }
  if (token === '9999') return { type: 'm', meters: 10000, text: '10 公里以上' }
  let m = token.match(/^(\d{4})$/)
  if (m) {
    const meters = Number(m[1])
    return { type: 'm', meters, text: meters >= 1000 ? `${(meters / 1000).toFixed(meters % 1000 ? 1 : 0)} 公里` : `${meters} 米` }
  }
  m = token.match(/^(P)?(\d{1,2})(?:\/(\d))?SM$/)
  if (m) {
    const miles = Number(m[2]) + (m[3] ? Number(m[3]) / 10 : 0)
    return { type: 'sm', miles, text: `${m[1] ? '大于 ' : ''}${miles} 英里` }
  }
  return null
}

function parseClouds(tokens) {
  const out = []
  for (const t of tokens) {
    const m = t.match(/^(FEW|SCT|BKN|OVC|SKC|CLR|NSC|NCD)(\d{3})?(CB|TCU)?$/)
    if (!m) continue
    out.push({
      cover: m[1],
      baseFt: m[2] ? Number(m[2]) * 100 : null,
      type: m[3] || null,
      raw: t
    })
  }
  return out
}

function cloudsText(clouds) {
  if (!clouds || !clouds.length) return '无显著云'
  return clouds.map(c => {
    const base = c.baseFt ? `，云底 ${c.baseFt} 英尺` : ''
    const type = c.type === 'CB' ? '（积雨云）' : c.type === 'TCU' ? '（浓积云）' : ''
    return `${CLOUD_COVER[c.cover] || c.cover}${type}${base}`
  }).join('；')
}

function weatherText(codes) {
  if (!codes || !codes.length) return '无重要天气现象'
  return codes.map(code => {
    const intensity = code.startsWith('-') ? '小' : code.startsWith('+') ? '强' : ''
    const body = code.replace(/^[-+]/, '').replace(/^VC/, '')
    let out = ''
    for (let i = 0; i < body.length; i += 2) {
      const pair = body.slice(i, i + 2)
      out += WX[pair] || pair
    }
    return `${intensity}${out}`
  }).join('、')
}

const flt = (cat) => ({ VFR: 'VFR（良好）', MVFR: 'MVFR（边缘）', IFR: 'IFR（差）', LIFR: 'LIFR（很差）' }[cat] || cat || '—')

// ---------- METAR ----------
/**
 * @param {string} raw 例如 "METAR ZSFZ 130200Z VRB01MPS 9999 OVC011 19/17 Q1016 NOSIG"
 */
export function parseMetar(raw) {
  const text = String(raw || '').trim()
  const rmkIndex = text.indexOf(' RMK ')
  const head = rmkIndex >= 0 ? text.slice(0, rmkIndex) : text
  const rmk = rmkIndex >= 0 ? text.slice(rmkIndex + 5) : ''
  const tokens = head.split(/\s+/)

  const result = {
    raw: text,
    station: null,
    time: null,
    wind: null,
    visibility: null,
    weather: [],
    clouds: [],
    temp: null,
    dewp: null,
    altimHpa: null,
    altimInHg: null,
    cavok: false,
    nosig: false,
    trend: '',
    rmk
  }

  let i = 0
  if (tokens[0] === 'METAR' || tokens[0] === 'SPECI') i = 1
  result.station = tokens[i++] || null

  // 观测时间 DDHHMMZ
  const tm = (tokens[i] || '').match(/^(\d{2})(\d{2})(\d{2})Z$/)
  if (tm) {
    result.time = { day: Number(tm[1]), hour: Number(tm[2]), minute: Number(tm[3]) }
    i++
  }

  // 逐 token 扫（顺序不强制，报文里偶尔乱序）
  const body = tokens.slice(i)
  for (const t of body) {
    if (/^(\d{3}|VRB)\d{2,3}(G\d{2,3})?(KT|MPS|KMH)$/.test(t) || /^\d{3}V\d{3}$/.test(t)) continue
    if (t === 'CAVOK') { result.cavok = true; result.visibility = parseVisibility(t); continue }
    if (t === 'NOSIG') { result.nosig = true; continue }
  }

  result.wind = parseWind(body)
  result.visibility = result.visibility || parseVisibility(body.find(t => /^(\d{4}|P?\d{1,2}(\/\d)?SM)$/.test(t)))
  result.weather = body.filter(t => /^[-+]?(VC)?(MI|PR|BC|DR|BL|SH|TS|FZ|RA|SN|DZ|GR|GS|PL|IC|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS){1,3}$/.test(t))
  result.clouds = parseClouds(body)

  const tt = body.find(t => /^(M?\d{2})\/(M?\d{2})?$/.test(t))
  if (tt) {
    const [a, b] = tt.split('/')
    const conv = (v) => (v ? Number(v.replace('M', '-')) : null)
    result.temp = conv(a)
    result.dewp = conv(b)
  }

  const q = body.find(t => /^Q\d{4}$/.test(t))
  if (q) result.altimHpa = Number(q.slice(1))
  const a = body.find(t => /^A\d{4}$/.test(t))
  if (a) result.altimInHg = Number(a.slice(1)) / 100

  // 趋势（BECMG / TEMPO / NOSIG 等）
  const trendIdx = body.findIndex(t => /^(BECMG|TEMPO|NOSIG)$/.test(t))
  if (trendIdx >= 0) result.trend = body.slice(trendIdx).join(' ')

  return result
}

/** METAR 释义行（给图片卡片用） */
export function metarAnalysis(m) {
  if (!m) return []
  const rows = []
  rows.push({ label: '地面风', value: windText(m.wind) })
  rows.push({ label: '能见度', value: m.visibility ? m.visibility.text : '无数据' })
  rows.push({
    label: '温度 / 露点',
    value: m.temp === null ? '无数据' : `${m.temp} ℃ / ${m.dewp === null ? '—' : `${m.dewp} ℃`}`
  })
  rows.push({
    label: '修正海压',
    value: m.altimHpa ? `${m.altimHpa} hPa` : m.altimInHg ? `${m.altimInHg.toFixed(2)} inHg` : '无数据'
  })
  rows.push({ label: '云层', value: cloudsText(m.clouds) })
  rows.push({ label: '天气现象', value: weatherText(m.weather) })
  if (m.nosig) rows.push({ label: '趋势', value: 'NOSIG —— 未来 2 小时无显著变化' })
  else if (m.trend) rows.push({ label: '趋势', value: m.trend })
  return rows
}

// ---------- TAF ----------
/**
 * @param {string} raw "TAF ZSFZ 122113Z 1300/1324 03004MPS 6000 BKN011 ... BECMG 1301/1302 ..."
 */
export function parseTaf(raw) {
  const text = String(raw || '').trim()
  const tokens = text.split(/\s+/)
  let i = 0
  if (tokens[0] === 'TAF' || tokens[0] === 'TAF AMD') i = 1
  const station = tokens[i++] || null

  const result = {
    raw: text,
    station,
    issue: null,
    validFrom: null,
    validTo: null,
    base: { wind: null, visibility: null, weather: [], clouds: [] },
    changes: [],
    maxT: null,
    minT: null
  }

  const im = (tokens[i] || '').match(/^(\d{2})(\d{2})(\d{2})Z$/)
  if (im) {
    result.issue = { day: Number(im[1]), hour: Number(im[2]), minute: Number(im[3]) }
    i++
  }
  const vm = (tokens[i] || '').match(/^(\d{2})(\d{2})\/(\d{2})(\d{2})$/)
  if (vm) {
    result.validFrom = { day: Number(vm[1]), hour: Number(vm[2]) }
    result.validTo = { day: Number(vm[3]), hour: Number(vm[4]) }
    i++
  }

  // 按变化组切段
  const segments = [{ type: 'BASE', tokens: [] }]
  for (; i < tokens.length; i++) {
    const t = tokens[i]
    if (/^(BECMG|TEMPO|FM\d{6}|PROB\d{2})$/.test(t)) {
      const seg = { type: t, tokens: [] }
      // 紧跟的时间范围 1301/1302 归入该段
      const range = (tokens[i + 1] || '').match(/^(\d{2})(\d{2})\/(\d{2})(\d{2})$/)
      if (range) {
        seg.from = { day: Number(range[1]), hour: Number(range[2]) }
        seg.to = { day: Number(range[3]), hour: Number(range[4]) }
        i++
      }
      segments.push(seg)
      continue
    }
    segments[segments.length - 1].tokens.push(t)
  }

  const describe = (seg) => ({
    wind: parseWind(seg.tokens),
    visibility: parseVisibility(seg.tokens.find(t => /^(\d{4}|CAVOK|P?\d{1,2}(\/\d)?SM)$/.test(t))),
    weather: seg.tokens.filter(t => /^[-+]?(VC)?(MI|PR|BC|DR|BL|SH|TS|FZ|RA|SN|DZ|GR|GS|PL|IC|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS){1,3}$/.test(t)),
    clouds: parseClouds(seg.tokens)
  })

  const [base, ...changes] = segments
  Object.assign(result.base, describe(base))
  for (const c of changes) {
    const d = describe(c)
    result.changes.push({ type: c.type, from: c.from, to: c.to, ...d })
  }

  for (const t of tokens) {
    const mx = t.match(/^TX(-?\d{2})\/(\d{4})Z$/)
    if (mx) result.maxT = Number(mx[1])
    const mn = t.match(/^TN(-?\d{2})\/(\d{4})Z$/)
    if (mn) result.minT = Number(mn[1])
  }

  return result
}

const p2 = (n) => String(n).padStart(2, '0')

/** TAF 释义行 */
export function tafAnalysis(t) {
  if (!t) return []
  const rows = []
  const range = (a, b) => (a && b ? `${p2(a.day)}日 ${p2(a.hour)}Z — ${p2(b.day)}日 ${p2(b.hour)}Z` : '—')
  rows.push({ label: '有效期', value: range(t.validFrom, t.validTo) })
  rows.push({ label: '基准风', value: windText(t.base.wind) })
  rows.push({ label: '基准能见度', value: t.base.visibility ? t.base.visibility.text : '未发布' })
  rows.push({ label: '基准云层', value: cloudsText(t.base.clouds) })
  if (t.maxT !== null || t.minT !== null) {
    rows.push({
      label: '温度预报',
      value: `最高 ${t.maxT ?? '—'} ℃ / 最低 ${t.minT ?? '—'} ℃`
    })
  }
  for (const c of t.changes) {
    const parts = []
    if (c.wind && c.wind.speed !== null) parts.push(windText(c.wind))
    if (c.visibility) parts.push(c.visibility.text)
    if (c.weather && c.weather.length) parts.push(weatherText(c.weather))
    if (c.clouds && c.clouds.length) parts.push(cloudsText(c.clouds))
    const note = c.type === 'BECMG' ? '逐渐转变' : c.type === 'TEMPO' ? '短时波动' : c.type
    const when = c.from ? `${range(c.from, c.to)}：` : ''
    rows.push({ label: c.type, value: `${note} · ${when}${parts.join('；') || '—'}` })
  }
  return rows
}

export { flt as flightCategoryText }
