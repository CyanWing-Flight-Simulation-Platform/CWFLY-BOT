import { formatOnlineStatus, getOnlineCardData } from '../services/fsd.js'
import { renderOnlineWithCache } from '../services/render.js'

/**
 * /在线状态 - 显示 FSD 在线概览
 *
 * RENDER_MODE=image 时发图片卡片（在线飞行员 / 管制员 / ATIS 三张表）；
 * 渲染或取数失败自动回落纯文本。
 */
export async function handleOnlineStatus(ws, event) {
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

  const mode = (process.env.RENDER_MODE || 'text').toLowerCase()

  if (mode === 'image' || mode === 'both') {
    try {
      let data
      try {
        data = await getOnlineCardData()
      } catch (err) {
        // 后端不可达时也出图（空表 + 0 计数），比直接回落纯文本更符合预期
        console.error('[ONLINE] 取数失败，输出空卡片：', err.message)
        const { localTimeText } = await import('../services/fsd.js')
        data = { updatedAt: localTimeText(), total: 0, pilots: [], controllers: [], atis: [] }
      }
      const png = await renderOnlineWithCache(data)
      sendImage(png)
      console.log(
        `[ONLINE] 图片卡片已发送 (${Math.round(png.length / 1024)} KB) —— 机组 ${data.pilots.length} / 管制 ${data.controllers.length} / ATIS ${data.atis.length}`
      )
      if (mode === 'both') sendText(await formatOnlineStatus())
      return
    } catch (err) {
      console.error('[ONLINE] 图片渲染失败，回落文本：', err.message)
    }
  }

  sendText(await formatOnlineStatus())
}
