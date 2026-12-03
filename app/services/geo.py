"""登录 IP → 城市级位置，供聊天室地图使用。

隐私约束（写在代码里，而不是只写在文档里）：
  · 坐标在**写库前**粗化到 0.1°（约 10 km），库里没有更精确的位置；
  · IP 本身只有拥有 `members.view` 权限的人能看到，地图接口不返回 IP；
  · 默认不向任何第三方发送 IP。HTTP 解析必须由运维显式配置 MOGAN_GEOIP_URL。

解析顺序：内网地址 → 本地 mmdb → HTTP 接口。都失败时返回 None，
调用方据此"不在地图上显示这个人"，而不是猜一个位置。
"""

from __future__ import annotations

import ipaddress
import logging
from dataclasses import asdict, dataclass
from datetime import timedelta
from functools import lru_cache
from typing import Any

from ..config import settings
from ..db import get_db, query_all, query_one
from ..security import iso, now_utc

logger = logging.getLogger(__name__)

#: 缓存有效期：IP 的归属地变化很慢，没必要每次登录都查
CACHE_DAYS = 7
#: 查询失败的 IP 也缓存一段时间，避免外部接口故障时每次登录都卡 2 秒
NEGATIVE_CACHE_HOURS = 6


@dataclass(frozen=True)
class Geo:
    lat: float
    lon: float
    city: str | None
    country: str | None
    source: str

    def public(self) -> dict[str, Any]:
        data = asdict(self)
        data.pop("source", None)
        return data


def _coarse(value: float) -> float:
    return round(float(value), 1)


def home() -> Geo:
    """内网成员的默认位置（MOGAN_GEO_HOME="纬度,经度,名称"）。"""
    try:
        lat, lon, *rest = [part.strip() for part in settings.geo_home.split(",")]
        return Geo(
            _coarse(float(lat)), _coarse(float(lon)), rest[0] if rest else "办公室", None, "lan"
        )
    except (ValueError, IndexError):
        return Geo(30.6, 119.9, "莫干山", None, "lan")


def is_private(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    # 用"非公网"而不是 is_private：Tailscale / 运营商级 NAT 的 100.64.0.0/10
    # 既不算 private 也不算 global，按内网处理才符合"同一张私有网络"的直觉
    return not addr.is_global


# ── 解析来源 ─────────────────────────────────────────────────────────────


@lru_cache(maxsize=1)
def _mmdb_reader():
    if not settings.geoip_db:
        return None
    try:
        import maxminddb  # 可选依赖：不装也能运行，只是没有离线解析
    except ImportError:
        logger.warning("配置了 MOGAN_GEOIP_DB 但未安装 maxminddb，离线 IP 解析不可用")
        return None
    try:
        return maxminddb.open_database(settings.geoip_db)
    except (OSError, ValueError) as exc:
        logger.warning("无法打开 GeoIP 数据库 %s：%s", settings.geoip_db, exc)
        return None


def _name(node: dict | None) -> str | None:
    names = (node or {}).get("names") or {}
    return names.get("zh-CN") or names.get("en")


def _lookup_mmdb(ip: str) -> Geo | None:
    reader = _mmdb_reader()
    if reader is None:
        return None
    try:
        rec = reader.get(ip) or {}
    except ValueError:
        return None
    loc = rec.get("location") or {}
    if loc.get("latitude") is None or loc.get("longitude") is None:
        return None
    return Geo(
        _coarse(loc["latitude"]),
        _coarse(loc["longitude"]),
        _name(rec.get("city")),
        _name(rec.get("country")),
        "mmdb",
    )


def _lookup_http(ip: str) -> Geo | None:
    """兼容常见免费接口的字段名：lat/lon（ip-api）与 latitude/longitude（ipwho.is 等）。"""
    if not settings.geoip_url:
        return None
    import httpx

    url = settings.geoip_url.replace("{ip}", ip)
    try:
        res = httpx.get(url, timeout=2.5)
        data = res.json()
    except (httpx.HTTPError, ValueError) as exc:
        logger.info("IP 解析接口失败（%s）：%s", ip, exc)
        return None
    if not isinstance(data, dict) or data.get("success") is False or data.get("status") == "fail":
        return None
    lat = data.get("lat", data.get("latitude"))
    lon = data.get("lon", data.get("longitude"))
    if lat is None or lon is None:
        return None
    country = data.get("country") or data.get("country_name")
    return Geo(_coarse(lat), _coarse(lon), data.get("city"), country, "http")


# ── 对外接口 ─────────────────────────────────────────────────────────────


def resolve(ip: str | None) -> Geo | None:
    if not ip:
        return None
    try:
        ipaddress.ip_address(ip)
    except ValueError:
        return None
    if is_private(ip):
        return home()

    now = now_utc()
    with get_db() as conn:
        cached = query_one(conn, "SELECT * FROM geo_cache WHERE ip = ?", (ip,))
    if cached:
        ttl = (
            timedelta(hours=NEGATIVE_CACHE_HOURS)
            if cached["lat"] is None
            else timedelta(days=CACHE_DAYS)
        )
        if cached["resolved_at"] >= iso(now - ttl):
            if cached["lat"] is None:
                return None
            return Geo(
                cached["lat"], cached["lon"], cached["city"], cached["country"], cached["source"]
            )

    geo = _lookup_mmdb(ip) or _lookup_http(ip)
    # 没配置任何来源时不写缓存：那不是"查不到"，而是"没查"
    if geo is not None or settings.geoip_db or settings.geoip_url:
        with get_db() as conn:
            conn.execute(
                """INSERT INTO geo_cache (ip, lat, lon, city, country, source, resolved_at)
                   VALUES (?,?,?,?,?,?,?)
                   ON CONFLICT(ip) DO UPDATE SET lat=excluded.lat, lon=excluded.lon,
                     city=excluded.city, country=excluded.country, source=excluded.source,
                     resolved_at=excluded.resolved_at""",
                (
                    ip,
                    geo.lat if geo else None,
                    geo.lon if geo else None,
                    geo.city if geo else None,
                    geo.country if geo else None,
                    geo.source if geo else "none",
                    iso(now),
                ),
            )
    return geo


def record(user_id: int, ip: str | None) -> dict[str, Any] | None:
    """记下成员这一次登录的来源，并更新其地图位置。

    手工设置的位置（source=manual）优先于 IP 推断——管理员替外派同事
    校正过的位置，不应在下一次登录时被 VPN 出口地址覆盖。
    返回成员当前对外可见的位置（可能为 None）。
    """
    if not ip:
        return user_geo(user_id)
    geo = resolve(ip)
    with get_db() as conn:
        row = query_one(conn, "SELECT geo_source FROM users WHERE id = ?", (user_id,))
        if row is None:
            return None
        conn.execute("UPDATE users SET last_ip = ? WHERE id = ?", (ip, user_id))
        if geo is not None and row["geo_source"] != "manual":
            conn.execute(
                """UPDATE users SET geo_lat=?, geo_lon=?, geo_city=?, geo_country=?,
                          geo_source=?, geo_at=? WHERE id=?""",
                (geo.lat, geo.lon, geo.city, geo.country, geo.source, iso(now_utc()), user_id),
            )
    return user_geo(user_id)


def set_manual(user_id: int, lat: float | None, lon: float | None, city: str | None) -> None:
    """管理员手工校正位置；lat 为 None 表示清除手工值，下一次登录重新按 IP 解析。"""
    with get_db() as conn:
        if lat is None or lon is None:
            conn.execute(
                "UPDATE users SET geo_lat=NULL, geo_lon=NULL, geo_city=NULL, geo_country=NULL, "
                "geo_source=NULL, geo_at=NULL WHERE id=?",
                (user_id,),
            )
        else:
            conn.execute(
                """UPDATE users SET geo_lat=?, geo_lon=?, geo_city=?, geo_country=NULL,
                          geo_source='manual', geo_at=? WHERE id=?""",
                (_coarse(lat), _coarse(lon), city, iso(now_utc()), user_id),
            )


def shape(row: dict[str, Any]) -> dict[str, Any] | None:
    if row.get("geo_lat") is None or row.get("geo_lon") is None:
        return None
    return {
        "lat": row["geo_lat"],
        "lon": row["geo_lon"],
        "city": row.get("geo_city"),
        "country": row.get("geo_country"),
    }


def user_geo(user_id: int | None) -> dict[str, Any] | None:
    if not user_id:
        return None
    with get_db() as conn:
        row = query_one(
            conn,
            "SELECT geo_lat, geo_lon, geo_city, geo_country FROM users WHERE id = ?",
            (user_id,),
        )
    return shape(row) if row else None


def people(limit: int = 300) -> list[dict[str, Any]]:
    """地图上的人：有位置、未停用；附上各自最后一条消息，地图首屏就有内容。"""
    with get_db() as conn:
        rows = query_all(
            conn,
            """SELECT u.id, u.display_name, u.avatar_hue, u.avatar_file, u.role, u.last_seen_at,
                      u.geo_lat, u.geo_lon, u.geo_city, u.geo_country,
                      m.body AS last_body, m.created_at AS last_at, m.source AS last_source
               FROM users u
               LEFT JOIN chat_messages m ON m.id = (
                   SELECT MAX(id) FROM chat_messages WHERE author_id = u.id
               )
               WHERE u.geo_lat IS NOT NULL AND u.status <> 'banned'
               ORDER BY COALESCE(m.id, 0) DESC, u.id
               LIMIT ?""",
            (limit,),
        )
    return [
        {
            "id": r["id"],
            "display_name": r["display_name"],
            "avatar_hue": r["avatar_hue"],
            "avatar_url": f"/media/{r['avatar_file']}" if r["avatar_file"] else None,
            "role": r["role"],
            "last_seen_at": r["last_seen_at"],
            "geo": shape(r),
            "last": (
                {"body": r["last_body"], "created_at": r["last_at"], "source": r["last_source"]}
                if r["last_body"]
                else None
            ),
        }
        for r in rows
    ]
