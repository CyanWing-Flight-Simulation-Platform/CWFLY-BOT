"""航路查询服务 - 调用 CTYFLY 官方机器人航路 API。

接口：GET https://www.ccflysim.cn/api/bot/nav/route
      ?origin=ZBAA&destination=ZSPD[&originRunway=36R][&destinationRunway=34L]
文档：D:\\CTYFLY-WEB\\docs\\bot-nav-api.md

- 无需登录；服务端配置 BOT_API_TOKEN 时必须带 X-API-Key（自动从 .env 读取）
- 返回精简结构：cycle / route / sid / star / costs / alternatives
- 推荐高度按 RVSM 规则计算：国内（中国大陆）用国内 RVSM，国外用国际 RVSM
- 新接口不可用时回退到 CWFLY 后端的本地估算接口（大圆距离 + DCT）
"""
import logging
import math
import re
from urllib.parse import urlencode

from .. import config
from . import http

API_URL = config.BOT_NAV_API_URL
API_TOKEN = config.BOT_API_TOKEN
CWFLY_API_URL = config.CWFLY_API_URL
API_TIMEOUT = 90  # 官方文档建议机器人超时 90s（实时规划可能需要数秒）

log = logging.getLogger(__name__)

# 常用机场坐标（新接口未返回坐标/失败时的兜底，用于计算航向/距离与 RVSM 推荐）
AIRPORT_COORDS = {
    'ZSSS': {'lat': 31.1979, 'lon': 121.3363}, 'ZSPD': {'lat': 31.1434, 'lon': 121.8053},
    'ZBAA': {'lat': 40.0799, 'lon': 116.6031}, 'ZBAD': {'lat': 39.5098, 'lon': 116.4105},
    'ZGGG': {'lat': 23.3925, 'lon': 113.2988}, 'ZGSZ': {'lat': 22.6394, 'lon': 113.8142},
    'ZGHA': {'lat': 28.1892, 'lon': 113.2200}, 'ZGNN': {'lat': 22.6083, 'lon': 108.1725},
    'ZUCK': {'lat': 29.7192, 'lon': 106.6417}, 'ZUUU': {'lat': 30.5786, 'lon': 103.9469},
    'ZPPP': {'lat': 25.1019, 'lon': 102.9292}, 'ZPLJ': {'lat': 26.6792, 'lon': 100.2461},
    'ZSHC': {'lat': 30.2295, 'lon': 120.4344}, 'ZSNB': {'lat': 29.8267, 'lon': 121.4619},
    'ZSNJ': {'lat': 31.7420, 'lon': 118.8620}, 'ZSOF': {'lat': 31.9889, 'lon': 116.9789},
    'ZSAM': {'lat': 24.5439, 'lon': 118.1275}, 'ZSFZ': {'lat': 25.9333, 'lon': 119.6667},
    'ZGSD': {'lat': 22.0069, 'lon': 113.3747}, 'ZGHK': {'lat': 19.7933, 'lon': 110.4525},
    'ZJHK': {'lat': 19.9349, 'lon': 110.4590}, 'ZJSY': {'lat': 18.3029, 'lon': 109.4122},
    'ZWWW': {'lat': 43.9072, 'lon': 87.4742}, 'ZWSH': {'lat': 39.5433, 'lon': 76.0200},
    'ZLXY': {'lat': 34.4471, 'lon': 108.7516}, 'ZLLL': {'lat': 36.5152, 'lon': 103.6200},
    'ZYHB': {'lat': 45.6234, 'lon': 126.2503}, 'ZYCC': {'lat': 43.9959, 'lon': 125.6850},
    'ZYTL': {'lat': 38.9657, 'lon': 121.5386}, 'ZYTX': {'lat': 41.6401, 'lon': 123.4834},
    'ZBTJ': {'lat': 39.1244, 'lon': 117.3462}, 'ZBNY': {'lat': 40.0732, 'lon': 116.6416},
    'ZBHH': {'lat': 40.8500, 'lon': 111.8233}, 'ZBDT': {'lat': 40.0603, 'lon': 113.4823},
    'ZHHH': {'lat': 30.7838, 'lon': 114.2081},
    'ZUGY': {'lat': 26.5383, 'lon': 106.8014}, 'ZUKJ': {'lat': 26.3222, 'lon': 109.4450},
    'ZPKM': {'lat': 25.2167, 'lon': 102.7417}, 'ZPDQ': {'lat': 27.7936, 'lon': 99.6772},
    'ZWYN': {'lat': 39.2333, 'lon': 75.2333}, 'ZWAK': {'lat': 41.2633, 'lon': 80.2572},
    'ZSQD': {'lat': 36.2661, 'lon': 120.3744}, 'ZSJN': {'lat': 36.8572, 'lon': 117.2161},
    'RCTP': {'lat': 25.0764, 'lon': 121.2239}, 'RCSS': {'lat': 25.0697, 'lon': 121.5525},
    'VHHH': {'lat': 22.3080, 'lon': 113.9185}, 'VMMC': {'lat': 22.1495, 'lon': 113.5914},
    'RJTT': {'lat': 35.5494, 'lon': 139.7798}, 'RJBB': {'lat': 34.4320, 'lon': 135.2304},
    'RKSI': {'lat': 37.4602, 'lon': 126.4407}, 'RKSS': {'lat': 37.5583, 'lon': 126.7906},
}

# 中国大陆机场 ICAO 第二个字母
CN_SECOND = set('BGHJLP SUYVWQ')


def is_domestic_icao(icao):
    """是否中国大陆机场（用于判断国内/国外 RVSM）。"""
    code = str(icao or '').upper()
    return len(code) >= 2 and code[0] == 'Z' and code[1] in CN_SECOND


def get_initial_bearing(lat1, lon1, lat2, lon2):
    """大圆起始方位角（度，0-359，000-179 为东向）。"""
    rad = math.pi / 180
    phi1 = lat1 * rad
    phi2 = lat2 * rad
    dlam = (lon2 - lon1) * rad
    y = math.sin(dlam) * math.cos(phi2)
    x = math.cos(phi1) * math.sin(phi2) - math.sin(phi1) * math.cos(phi2) * math.cos(dlam)
    return (math.atan2(y, x) * 180 / math.pi + 360) % 360


def great_circle_nm(lat1, lon1, lat2, lon2):
    """大圆距离（海里）。"""
    r = 3440.065
    rad = math.pi / 180
    phi1 = lat1 * rad
    phi2 = lat2 * rad
    dphi = (lat2 - lat1) * rad
    dlam = (lon2 - lon1) * rad
    a = math.sin(dphi / 2) ** 2 + math.cos(phi1) * math.cos(phi2) * math.sin(dlam / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def round_to_rvsm(alt_ft, eastward, domestic):
    """按 RVSM 规则将基准高度取整到合法高度层。"""
    odd = [290, 310, 330, 350, 370, 390, 410]          # 东向层
    even_dom = [300, 320, 340, 360, 380, 400]          # 国内西向层
    even_intl = [280, 300, 320, 340, 360, 380, 400]    # 国际西向层
    table = odd if eastward else (even_dom if domestic else even_intl)
    fl = round(alt_ft / 100)
    best = table[0]
    best_diff = abs(table[0] - fl)
    for t in table:
        d = abs(t - fl)
        if d < best_diff:
            best, best_diff = t, d
    return best


def fl_to_meters_cn(fl):
    """中国 RVSM 高度层：FL → 米制（China RVSM FLAS）。"""
    mapping = {
        290: 8900, 310: 9500, 330: 10100, 350: 10700, 370: 11300, 390: 11900, 410: 12500,
        300: 9200, 320: 9800, 340: 10400, 360: 11000, 380: 11600, 400: 12200,
    }
    return mapping.get(fl, '')


def estimate_base_alt(nm):
    """无巡航高度时按距离估算基准高度。"""
    if nm < 400:
        return 29000
    if nm < 800:
        return 33000
    if nm < 1500:
        return 35000
    return 37000


def _coord(pair):
    """从新接口返回的 {lat, lon} 或本地坐标表里取坐标。"""
    if not isinstance(pair, dict):
        return None
    try:
        lat = float(pair.get('lat'))
        lon = float(pair.get('lon'))
    except (TypeError, ValueError):
        return None
    if lat == 0 and lon == 0:
        return None
    return lat, lon


async def fetch_bot_route(dep, arr, origin_runway=None, destination_runway=None):
    """调用 CTYFLY 官方机器人航路 API（GET）。失败抛 RuntimeError。"""
    params = {'origin': dep.upper(), 'destination': arr.upper()}
    if origin_runway:
        params['originRunway'] = origin_runway.upper()
    if destination_runway:
        params['destinationRunway'] = destination_runway.upper()
    url = f'{API_URL}?{urlencode(params)}'
    headers = {
        'Accept': 'application/json',
        'User-Agent': 'CWFLY-Bot/1.0 (+https://www.cwflysim.cn)',
    }
    if API_TOKEN:
        headers['X-API-Key'] = API_TOKEN
    resp = await http.http_get(url, timeout=API_TIMEOUT, headers=headers)
    if resp.status_code != 200:
        message = ''
        try:
            message = (resp.json() or {}).get('error') or ''
        except Exception as exc:  # noqa: BLE001 - 非 JSON 错误体
            log.debug('航路 API 错误响应不是 JSON: %s', exc)
        raise RuntimeError(message or f'HTTP {resp.status_code}')
    data = resp.json()
    if not isinstance(data, dict) or not data.get('ok'):
        raise RuntimeError(str((data or {}).get('error') or '航路服务返回失败'))
    return data


async def _local_fallback(dep, arr):
    """官方航路服务不可用时的本地估算（CWFLY 后端）。"""
    try:
        url = f'{CWFLY_API_URL}/charts/route/local?dep={dep}&arr={arr}'
        resp = await http.http_get(url, timeout=8)
        if resp.status_code != 200:
            return None
        data = resp.json()
        if not data.get('success'):
            return None
        return data.get('data') or None
    except Exception:  # noqa: BLE001 - 兜底失败不影响主流程
        return None


def _recommend_altitude(lines, dep, arr, nm, origin, destination):
    """追加 RVSM 推荐高度。"""
    domestic = is_domestic_icao(dep) and is_domestic_icao(arr)
    dep_pos = _coord(origin) or _coord(AIRPORT_COORDS.get(dep.upper()))
    arr_pos = _coord(destination) or _coord(AIRPORT_COORDS.get(arr.upper()))
    eastward = None
    if dep_pos and arr_pos:
        bearing = get_initial_bearing(dep_pos[0], dep_pos[1], arr_pos[0], arr_pos[1])
        eastward = bearing < 180
        if nm is None:
            nm = great_circle_nm(dep_pos[0], dep_pos[1], arr_pos[0], arr_pos[1])
    if eastward is None:
        return
    base = estimate_base_alt(nm or 0)
    fl = round_to_rvsm(base, eastward, domestic)
    direction = '东向' if eastward else '西向'
    if domestic:
        meters = fl_to_meters_cn(fl)
        label = f'{meters}米' if meters else f'FL{fl}'
        lines.append(f'推荐高度：{label}（国内RVSM·{direction}）')
    else:
        lines.append(f'推荐高度：FL{fl}（国际RVSM·{direction}）')


def _format_route(data, dep, arr):
    """把精简返回格式化为 QQ 机器人可直接发送的纯文本。"""
    cycle = data.get('cycle') or '-'
    costs = data.get('costs') or {}
    total = costs.get('total')
    nm = None
    if isinstance(total, (int, float)) and total > 0:
        nm = float(total)

    lines = [f'航路查询 {dep} → {arr}']
    head = f'AIRAC {cycle}'
    if nm:
        head += f' ｜ 总距离 {round(nm)} nm'
    lines.append(head)

    route = str(data.get('route') or '').strip()
    if route:
        shown = route if len(route) <= 500 else route[:500] + '…'
        lines.append(f'航路：{shown}')

    sid = data.get('sid') or {}
    if sid.get('exit'):
        lines.append(f"SID：{sid.get('procedure') or '直飞'} → {sid.get('exit')}")
    star = data.get('star') or {}
    if star.get('entry'):
        lines.append(f"STAR：{star.get('entry')} → {star.get('procedure') or '直飞'}")

    _recommend_altitude(lines, dep, arr, nm, data.get('origin'), data.get('destination'))

    alternatives = data.get('alternatives') or []
    if alternatives:
        alt = str(alternatives[0])
        lines.append(f'备选：{alt if len(alt) <= 200 else alt[:200] + "…"}')

    lines.append('航路仅供参考，以现场管制指令为准。')
    return '\n'.join(lines)


async def query_route(dep, arr, origin_runway=None, destination_runway=None):
    """查询航路并返回机器人消息文本。"""
    try:
        data = await fetch_bot_route(dep, arr, origin_runway, destination_runway)
        return _format_route(data, dep.upper(), arr.upper())
    except Exception as exc:  # noqa: BLE001 - 对外只返回友好提示
        message = str(exc)
        if re.search(r'没有机场|没有该机场|not found', message, re.IGNORECASE):
            return f'导航数据中没有机场：{dep} 或 {arr}，请检查 ICAO 代码。'

    local = await _local_fallback(dep, arr)
    if local:
        route = str(local.get('route') or 'DCT')
        lines = [
            f'航路查询 {dep.upper()} → {arr.upper()}',
            f"距离：{local.get('distance')} nm ｜ 预计：{local.get('flight_time')}",
            f'航路：{route}',
            '官方航路服务暂不可用，以上为本地估算。',
        ]
        return '\n'.join(lines)
    return '航路服务暂时不可用，请稍后重试。'
