/**
 * 航空气象服务
 *
 * 主数据源：aviationweather.gov（NOAA 官方，全球 METAR/TAF，JSON）
 * 备用数据源：CWFLY 主站 CWFLY_API_URL/weather?icao=（本地/自建后端）
 *
 * 对外返回统一结构：
 *   { icao, name, source, metar, taf, obsTime, issueTime, fltCat }
 */

import { normalizeIcao } from '../utils/validator.js'

const CWFLY_API_URL = process.env.CWFLY_API_URL || 'http://127.0.0.1:3000/api'
const AWC_BASE = 'https://aviationweather.gov/api/data'
const TIMEOUT_MS = Number(process.env.WEATHER_TIMEOUT_MS || 9000)

async function fetchJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': 'CWFLY-BOT/1.1 (+https://cwflysim.cn)' }
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

/** aviationweather.gov —— METAR */
async function fetchAwcMetar(icao) {
  const list = await fetchJson(`${AWC_BASE}/metar?ids=${encodeURIComponent(icao)}&format=json&hours=4`)
  if (!Array.isArray(list) || list.length === 0) return null
  // 取最新一条
  const sorted = list
    .slice()
    .sort((a, b) => Number(b.obsTime || 0) - Number(a.obsTime || 0))
  const m = sorted[0]
  return {
    metar: m.rawOb || '',
    taf: '',
    name: m.name || '',
    obsTime: m.reportTime ? new Date(m.reportTime) : m.obsTime ? new Date(Number(m.obsTime) * 1000) : null,
    fltCat: m.fltCat || '',
    source: 'aviationweather.gov'
  }
}

/** aviationweather.gov —— TAF */
async function fetchAwcTaf(icao) {
  const list = await fetchJson(`${AWC_BASE}/taf?ids=${encodeURIComponent(icao)}&format=json`)
  if (!Array.isArray(list) || list.length === 0) return null
  const t = list[0]
  return {
    taf: t.rawTAF || '',
    issueTime: t.issueTime ? new Date(t.issueTime) : null,
    name: t.name || ''
  }
}

/** CWFLY 自建后端（旧结构） */
async function fetchCwfly(icao) {
  const res = await fetch(`${CWFLY_API_URL}/weather?icao=${encodeURIComponent(icao)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS)
  })
  if (!res.ok) return null
  const json = await res.json()
  if (!json.success || !json.data) return null
  return {
    metar: json.data.metar || '',
    taf: json.data.taf || '',
    name: json.data.name || json.data.airport || '',
    obsTime: null,
    fltCat: json.data.fltCat || '',
    source: 'CWFLY 主站 API'
  }
}

/**
 * 取某机场气象（METAR + TAF）
 * @param {string} icao
 */
export async function getWeather(icao) {
  const code = normalizeIcao(icao)
  if (!code) return null

  const result = {
    icao: code,
    name: '',
    source: '',
    metar: '',
    taf: '',
    obsTime: null,
    issueTime: null,
    fltCat: ''
  }

  // 1) 主源：aviationweather.gov
  try {
    const [m, t] = await Promise.all([fetchAwcMetar(code), fetchAwcTaf(code).catch(() => null)])
    if (m) {
      Object.assign(result, { metar: m.metar, name: m.name, obsTime: m.obsTime, fltCat: m.fltCat, source: m.source })
      if (t) {
        result.taf = t.taf
        result.issueTime = t.issueTime
        if (!result.name && t.name) result.name = t.name
      }
      if (result.metar || result.taf) return result
    }
  } catch (err) {
    console.error(`[weather] aviationweather 取数失败 ${code}:`, err.message)
  }

  // 2) 备用：CWFLY 后端
  try {
    const c = await fetchCwfly(code)
    if (c) {
      Object.assign(result, c)
      return result
    }
  } catch (err) {
    console.error(`[weather] CWFLY 后端取数失败 ${code}:`, err.message)
  }

  return null
}

/** 纯文本 METAR（text 模式下使用，保持老格式） */
export async function formatMetar(icao) {
  try {
    const data = await getWeather(icao)
    if (!data || !data.metar) return `无法获取 ${icao} 的气象数据。`
    return `${icao} METAR\n${data.metar}`
  } catch {
    return `${icao} 气象服务暂时不可用。`
  }
}

/** 纯文本 TAF（支持逗号分隔多个，最多 5 个） */
export async function formatTaf(icaoInput) {
  const icaos = String(icaoInput)
    .split(/[,，\s]+/)
    .map(normalizeIcao)
    .filter(Boolean)
    .slice(0, 5)
  if (icaos.length === 0) return '请指定有效的 ICAO 代码（4 位字母）。'

  const results = await Promise.allSettled(
    icaos.map(async (icao) => {
      const data = await getWeather(icao)
      if (!data || !data.taf) return `${icao}：无法获取数据`
      return `${icao} TAF\n${data.taf}`
    })
  )

  return results
    .map(r => (r.status === 'fulfilled' ? r.value : '查询失败'))
    .join('\n\n')
}
