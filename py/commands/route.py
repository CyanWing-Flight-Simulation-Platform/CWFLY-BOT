"""航路查询命令。"""
from .. import onebot, validator
from ..services.route import query_route


def _norm_runway(value):
    """跑道号规范化：36R / 34L / 09 / 18 → 大写并做基本格式校验，非法返回空串。"""
    text = str(value or '').strip().upper()
    if not 1 <= len(text) <= 3:
        return ''
    if text[-1].isalpha():
        if text[-1] not in ('L', 'C', 'R'):
            return ''
        number = text[:-1]
    else:
        number = text
    if not number.isdigit() or not 1 <= int(number) <= 36:
        return ''
    return text


async def handle_route(ws, event, args):
    if not args or len(args) < 2:
        await onebot.reply(ws, event, '使用方法：/航路 ZSPD ZBAA [起飞跑道] [到达跑道]')
        return

    dep = validator.normalize_icao(args[0])
    arr = validator.normalize_icao(args[1])
    if not dep or not arr:
        await onebot.reply(ws, event, 'ICAO 代码必须为 4 位字母数字。')
        return

    origin_runway = _norm_runway(args[2]) if len(args) >= 3 else ''
    destination_runway = _norm_runway(args[3]) if len(args) >= 4 else ''
    if len(args) >= 3 and not origin_runway:
        await onebot.reply(ws, event, '起飞跑道格式不正确，示例：36R、34L、09。')
        return
    if len(args) >= 4 and not destination_runway:
        await onebot.reply(ws, event, '到达跑道格式不正确，示例：36R、34L、09。')
        return

    text = await query_route(dep, arr, origin_runway or None, destination_runway or None)
    await onebot.reply(ws, event, text)
