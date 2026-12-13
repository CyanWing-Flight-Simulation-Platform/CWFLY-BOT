import { formatTaf, getWeather } from '../services/weather.js'
import { parseMetar, metarAnalysis, parseTaf, tafAnalysis } from '../services/metarParse.js'
import { renderWithCache } from '../services/render.js'
import { normalizeIcao } from '../utils/validator.js'

/** RENDER_MODE = text（默认）| image | both */
function renderMode() {
  return (process.env.RENDER_MODE || 'text').toLowerCase()
}

function nowLocalText() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  try {
    const s = d.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    return s.replace(/\//g, '-')
  } catch {
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }
}

/**
 * /metar <ICAO>
 *
 * RENDER_MODE=image 时发图片卡片（METAR + TAF + 中文释义），渲染失败自动回落纯文本。
 */
export async function handleMetar(ws, event, args) {
  const { sendGroupMessage, sendPrivateMessage, sendGroupImage, sendPrivateImage } =
    await import('../utils/onebot.js')

  const isGroup = event.message_type === 'group'
  const sendText = (msg) => {
    if (isGroup) sendGroupMessage(ws, event.group_id, msg)
    else sendPrivateMessage(ws, event.user_id, msg)
  }
  const sendImage = (png) => {
    if (isGroup) sendGroupImage(ws, event.group_id, png)
    else sendPrivateImage(ws, event.user_id, png)
  }

  if (!args || args.length === 0) {
    sendText('使用方法：/metar ZSPD')
    return
  }

  const icao = normalizeIcao(args[0])
  if (!icao) {
    sendText('无效的 ICAO 代码：「' + args[0] + '」应为 4 位字母（如 ZSPD）。')
    return
  }

  const mode = renderMode()

  const textReply = async () => {
    const data = await getWeather(icao)
    if (!data || !data.metar) {
      sendText(`无法获取 ${icao} 的气象数据。`)
      return
    }
    sendText(`${icao} METAR\n${data.metar}`)
  }

  if (mode === 'image' || mode === 'both') {
    try {
      const data = await getWeather(icao)
      if (!data || (!data.metar && !data.taf)) {
        await textReply()
        return
      }

      const metar = data.metar ? parseMetar(data.metar) : null
      const taf = data.taf ? parseTaf(data.taf) : null

      const png = await renderWithCache({
        icao,
        airportName: data.name || '',
        updatedAt: nowLocalText(),
        metar: {
          raw: data.metar || '',
          rows: metar ? metarAnalysis(metar) : []
        },
        taf: taf ? { raw: taf.raw, rows: tafAnalysis(taf) } : null
      })

      sendImage(png)
      console.log(`[METAR] ${icao} 图片卡片已发送 (${Math.round(png.length / 1024)} KB, 源: ${data.source})`)
      if (mode === 'both') await textReply()
      return
    } catch (err) {
      console.error(`[METAR] ${icao} 渲染失败，回落文本：`, err.message)
    }
  }

  await textReply()
}

/**
 * /taf <ICAO1,ICAO2,...> - 查询 TAF 报（最多 5 个，纯文本）
 */
export async function handleTaf(ws, event, args) {
  const { sendGroupMessage, sendPrivateMessage } = await import('../utils/onebot.js')
  const send = (msg) => {
    if (event.message_type === 'group') sendGroupMessage(ws, event.group_id, msg)
    else sendPrivateMessage(ws, event.user_id, msg)
  }

  if (!args || args.length === 0) {
    send('使用方法：/taf ZBAA,ZSPD')
    return
  }

  const rawItems = args.join(',').split(/[,，\s]+/).filter(Boolean)
  if (rawItems.length === 0) {
    send('使用方法：/taf ZBAA,ZSPD')
    return
  }

  const invalid = rawItems.filter(i => !normalizeIcao(i))
  if (invalid.length > 0) {
    send(`无效的 ICAO 代码：${invalid.join('、')}（应为 4 位字母，如 ZSPD）`)
    return
  }

  const text = await formatTaf(rawItems.slice(0, 5).join(','))
  send(text)
}
