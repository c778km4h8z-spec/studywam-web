#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Mac 微信到账监听 v3（OCR 主来源，vmq 协议上报到 StudyWAM Worker）。

原理（实测：微信 Mac 4.x 几乎不暴露辅助功能文字，所以改用 OCR）：
  每 3 秒按窗口 ID 截取「微信」主窗口（被其他窗口挡住也能截，截图只在内存里），
  用 macOS Vision 文字识别（zh-Hans + en-US，精确模式）得到每行文字和位置，
  再把「微信收款助手」里的「收款到账通知」卡片解析成 (日期, 时间, 今日第N笔, 金额)。
  新卡片按 vmq 协议签名上报：
    GET {scheme}://{host}/appPush?t={ms}&type=1&price={x.xx}&sign=md5("1"+price+t+key)
  只有最近 60 秒内 OCR 成功截到微信窗口并识别出文字时，才每 30 秒发心跳：
    GET {scheme}://{host}/appHeart?t={ms}&sign=md5(t+key)
  所以服务端看到的心跳 = 监听真实可用。辅助功能 / 通知横幅保留为可选来源（默认关闭）。

真正防止误开通的是服务端：每笔订单金额唯一（套餐价 + 随机分尾），只有金额完全相等才自动开通。

需要的权限：屏幕录制（授权给虚拟环境背后的真实 Python 程序）。
配置（优先级：命令行 > 环境变量 > 配置文件 ~/.config/studywam-payment-listen.conf）：
    LISTEN_HOST    Worker 域名，默认 studywam.com（不要带 http://）
    LISTEN_KEY     与 Worker secret LISTEN_PAYMENT_KEY 相同的值（绝不进仓库 / plist / 聊天）
    LISTEN_SCHEME  https（默认）或 http

常用命令：
    python mac-wechat-listener.py --diagnose      # 自检：屏幕录制权限、微信窗口、OCR 行数、收款卡片（脱敏）
    python mac-wechat-listener.py --dry-run --once
    python mac-wechat-listener.py --test-push 0.01
    python mac-wechat-listener.py                 # 正式运行（setup.sh 会配成开机自启）
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Iterable

WECHAT_BUNDLE_IDS = ("com.tencent.xinWeChat",)
WECHAT_PROCESS_NAMES = ("WeChat", "微信")
NOTIFICATION_CENTER_BUNDLE_ID = "com.apple.notificationcenterui"

HEARTBEAT_INTERVAL = 30
POLL_INTERVAL = 3
AX_MAX_DEPTH = 40
AX_MAX_NODES = 20000
BLOCK_MAX_TEXTS = 25
BLOCK_MAX_CHARS = 400
CROSS_SOURCE_DEDUP_SECONDS = 120
STALE_RECEIPT_SECONDS = 2 * 60 * 60
ENTRY_TTL_SECONDS = 30 * 24 * 60 * 60

STATE_DIR = Path.home() / ".local" / "share" / "studywam-payment-listen"
STATE_FILE = STATE_DIR / "state-v2.json"
CONFIG_FILE = Path.home() / ".config" / "studywam-payment-listen.conf"

SOURCE_WINDOW = "wechat_window"
SOURCE_BANNER = "notification_banner"

# ---------------------------------------------------------------------------
# 纯文本识别（无 macOS 依赖，可单测）
# ---------------------------------------------------------------------------

STRONG_KEYWORDS = ("微信支付", "微信收款助手", "收款到账", "二维码收款", "收款通知", "向你付款")
HINT_KEYWORDS = ("到账", "收款")
EXCLUDE_KEYWORDS = ("退款", "已支付", "支付成功", "付款成功", "你已付款", "转账给", "消费")

_NUM = r"(\d{1,6}(?:\.\d{1,2})?)"
LABELED_AMOUNT_RE = re.compile(r"(?:收款金额|到账金额|金额)[:：]?[¥￥]?" + _NUM)
YUAN_SIGN_RE = re.compile(r"[¥￥]" + _NUM)
YUAN_SUFFIX_RE = re.compile(_NUM + r"元")
RECEIVE_PREFIX_RE = re.compile(r"收款[:：]?" + _NUM)

FULL_DATETIME_RE = re.compile(
    r"(20\d{2})[-/年.](\d{1,2})[-/月.](\d{1,2})日?(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?"
)


def normalize_text(text: str) -> str:
    """去掉所有空白，并去掉数字里的千分位逗号。"""
    norm = re.sub(r"\s+", "", text or "")
    norm = re.sub(r"(?<=\d),(?=\d{3})", "", norm)
    return norm


def is_receipt_text(text: str) -> bool:
    norm = normalize_text(text)
    if not norm:
        return False
    if any(k in norm for k in EXCLUDE_KEYWORDS):
        return False
    if not any(k in norm for k in STRONG_KEYWORDS):
        return False
    return any(h in norm for h in HINT_KEYWORDS)


def extract_amount(text: str) -> str | None:
    """返回 "x.xx"；不是收款消息或找不到金额返回 None。

    支持：¥0.01、￥0.01、0.01元、收款0.01、收款金额：¥0.01，以及被拆开后再拼接的文字。
    """
    if not is_receipt_text(text):
        return None
    norm = normalize_text(text)
    for pattern in (LABELED_AMOUNT_RE, YUAN_SIGN_RE, YUAN_SUFFIX_RE, RECEIVE_PREFIX_RE):
        m = pattern.search(norm)
        if not m:
            continue
        try:
            value = float(m.group(1))
        except ValueError:
            continue
        if value <= 0:
            continue
        return f"{value:.2f}"
    return None


def receipt_datetime(text: str) -> datetime | None:
    """如果消息里带完整日期时间（如 2026-10-17 20:01），解析出来用于判断是否是旧消息。"""
    m = FULL_DATETIME_RE.search(normalize_text(text))
    if not m:
        return None
    y, mo, d, h, mi, s = m.groups()
    try:
        return datetime(int(y), int(mo), int(d), int(h), int(mi), int(s or 0))
    except ValueError:
        return None


KEEP_WORDS = (
    "微信支付", "微信收款助手", "收款到账", "二维码收款", "收款通知", "向你付款",
    "收款金额", "到账金额", "收款到账通知", "今日第", "笔", "共计", "月", "日",
    "收款", "到账", "金额", "元", "微信",
)


def redact(text: str, show_all: bool = False) -> str:
    """诊断输出用：保留数字、标点和收款关键词，其余文字替换成 •，避免泄露聊天内容。"""
    if show_all:
        return text
    out: list[str] = []
    i = 0
    while i < len(text):
        for word in KEEP_WORDS:
            if text.startswith(word, i):
                out.append(word)
                i += len(word)
                break
        else:
            ch = text[i]
            if ch.isdigit() or ch.isspace() or ch in "¥￥.:：,，-/()（）[]【】":
                out.append(ch)
            else:
                out.append("•")
            i += 1
    return "".join(out)


# ---------------------------------------------------------------------------
# AX 树抽象（真实实现用 pyobjc；测试用假的 accessor）
# ---------------------------------------------------------------------------

TEXT_ATTRIBUTES = ("AXValue", "AXTitle", "AXDescription")


@dataclass
class Node:
    role: str
    texts: list[str] = field(default_factory=list)
    children: list["Node"] = field(default_factory=list)


class Accessor:
    """读取 AX 元素属性的最小接口。attr 返回 None 表示没有该属性或读取失败。"""

    def attr(self, element: Any, name: str) -> Any:  # pragma: no cover - 接口
        raise NotImplementedError


def build_tree(accessor: Accessor, element: Any, depth: int = 0, budget: list[int] | None = None) -> Node | None:
    if budget is None:
        budget = [AX_MAX_NODES]
    if depth > AX_MAX_DEPTH or budget[0] <= 0:
        return None
    budget[0] -= 1
    role = accessor.attr(element, "AXRole")
    node = Node(role=str(role) if role else "")
    for name in TEXT_ATTRIBUTES:
        value = accessor.attr(element, name)
        if isinstance(value, str):
            value = value.strip()
            if value and value not in node.texts:
                node.texts.append(value)
    children = accessor.attr(element, "AXChildren") or []
    try:
        iterator = list(children)
    except TypeError:
        iterator = []
    for child in iterator:
        sub = build_tree(accessor, child, depth + 1, budget)
        if sub is not None:
            node.children.append(sub)
    return node


def iter_texts(node: Node) -> Iterable[str]:
    yield from node.texts
    for child in node.children:
        yield from iter_texts(child)


def subtree_text(node: Node) -> tuple[str, int]:
    """把子树里所有文字按顺序拼起来（去掉相邻重复），返回 (文字, 文字段数)。"""
    parts: list[str] = []
    for t in iter_texts(node):
        if not parts or parts[-1] != t:
            parts.append(t)
    return " ".join(parts), len(parts)


def find_receipt_blocks(node: Node) -> list[str]:
    """找出「最小的」包含完整收款信息的子树。

    一条消息的「微信支付」「收款到账」「¥0.01」可能是三个兄弟文字节点，
    所以要在父节点上拼接后再匹配；但只取最小命中，避免整个聊天窗口被当成一条消息。
    """
    child_blocks: list[str] = []
    for child in node.children:
        child_blocks.extend(find_receipt_blocks(child))
    if child_blocks:
        return child_blocks
    text, count = subtree_text(node)
    if count == 0 or count > BLOCK_MAX_TEXTS or len(text) > BLOCK_MAX_CHARS:
        return []
    if extract_amount(text) is not None:
        return [text]
    return []


# ---------------------------------------------------------------------------
# 去重 / 预热 / 状态持久化（无 macOS 依赖，可单测）
# ---------------------------------------------------------------------------


def block_key(source: str, text: str) -> str:
    return hashlib.sha256(f"{source}\n{normalize_text(text)}".encode("utf-8")).hexdigest()


class Deduper:
    """决定哪些收款消息是「新的」，需要上报。

    - 身份 = (来源, 规范化后的整段消息文字)；同一快照里相同文字出现几次就算几条。
    - 微信窗口：某段文字出现次数比记录的多 → 多出来的就是新消息（相同金额的新收款也会上报）。
      次数变少（滚出可视区）不减记录，避免滚回来时重复上报。
    - 通知横幅：横幅消失后计数清零，下次再出现相同横幅视为新的一笔。
    - 预热：某来源第一次读到非空内容时，只记为已读、不上报（避免把历史收款全报一遍）。
    - 记录首次看到时间 first_seen / 最后看到时间 last_seen，30 天未见自动清理。
    """

    def __init__(self, state: dict | None = None):
        state = state or {}
        self.state: dict = {"version": 2, "sources": state.get("sources", {})}
        self.recent_pushes: dict[str, float] = {}

    @property
    def is_empty(self) -> bool:
        return not self.state["sources"]

    def _source(self, source: str) -> dict:
        return self.state["sources"].setdefault(source, {"warmed": False, "entries": {}})

    def process(self, source: str, blocks: list[str], now: float) -> list[str]:
        src = self._source(source)
        entries: dict = src["entries"]
        keys = [block_key(source, b) for b in blocks]
        counts = Counter(keys)
        text_by_key = {k: b for k, b in zip(keys, blocks)}

        if not src["warmed"]:
            if not blocks:
                return []
            for k, c in counts.items():
                entries[k] = {"count": c, "first_seen": now, "last_seen": now, "visible": True}
            src["warmed"] = True
            return []

        new_blocks: list[str] = []
        for k, cur in counts.items():
            entry = entries.get(k)
            if entry is None:
                prev = 0
            elif source == SOURCE_BANNER and not entry.get("visible", False):
                prev = 0
            else:
                prev = int(entry.get("count", 0))
            if cur > prev:
                new_blocks.extend([text_by_key[k]] * (cur - prev))
            if entry is None:
                entries[k] = {"count": cur, "first_seen": now, "last_seen": now, "visible": True}
            else:
                entry["count"] = cur if source == SOURCE_BANNER else max(prev, cur)
                entry["last_seen"] = now
                entry["visible"] = True

        for k, entry in list(entries.items()):
            if k not in counts:
                entry["visible"] = False
                if source == SOURCE_BANNER:
                    entry["count"] = 0
            if now - float(entry.get("last_seen", now)) > ENTRY_TTL_SECONDS:
                del entries[k]
        return new_blocks

    def should_push(self, amount: str, now: float) -> bool:
        """同一金额 120 秒内只报一次（同一笔可能同时出现在横幅和窗口里）。"""
        last = self.recent_pushes.get(amount)
        if last is not None and now - last < CROSS_SOURCE_DEDUP_SECONDS:
            return False
        self.recent_pushes[amount] = now
        for a, ts in list(self.recent_pushes.items()):
            if now - ts > CROSS_SOURCE_DEDUP_SECONDS:
                del self.recent_pushes[a]
        return True


def load_state(path: Path = STATE_FILE) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except Exception as exc:
        log(f"WARN: 状态文件损坏，将重新预热: {exc}")
        return None


def save_state(state: dict, path: Path = STATE_FILE) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
        os.chmod(tmp, 0o600)
        tmp.replace(path)
    except Exception as exc:
        log(f"WARN: 保存状态失败: {exc}")


# ---------------------------------------------------------------------------
# OCR 收款卡片解析（主来源；无 macOS 依赖，可单测）
# ---------------------------------------------------------------------------

SOURCE_OCR = "wechat_ocr"
OCR_STATE_FILE = STATE_DIR / "state-ocr-v3.json"
OCR_SEEN_TTL_SECONDS = 3 * 24 * 60 * 60
OCR_HEALTH_WINDOW_SECONDS = 60
OCR_MIN_LINES_FOR_HEALTH = 2
CARD_MAX_LINES = 14

CARD_ANCHOR_RE = re.compile(r"收款到账通[知如]|到账通知")
AMOUNT_LABEL_RE = re.compile(r"收款金[额颔]")
# OCR 可能把 ¥ 认成 Y / 半 / 羊，把小数点认成逗号或中点。
_MONEY = r"(\d{1,6}[.,·](?:\d{2}))"
_CURRENCY = r"[¥￥YyҰ半羊]"
MONEY_WITH_SIGN_RE = re.compile(_CURRENCY + r"\s*" + _MONEY)
MONEY_BARE_RE = re.compile(r"^\s*" + _CURRENCY + r"?\s*" + _MONEY + r"\s*$")
NTH_RE = re.compile(r"第\s*(\d{1,3})\s*笔")
TOTAL_RE = re.compile(r"共\s*计\s*" + _CURRENCY + r"?\s*" + _MONEY)
PREVIEW_RE = re.compile(r"微信支付收款\s*(\d{1,6}[.,]\d{2})\s*元")

_TIME = r"(?P<ampm>上午|下午|中午|晚上|凌晨|早上)?\s*(?P<h>\d{1,2})\s*[:：.]\s*(?P<m>\d{2})"
# 单独的时间行只认冒号（避免把「0.01」当成 0 点 01 分）。
_TIME_STRICT = r"(?P<ampm>上午|下午|中午|晚上|凌晨|早上)?\s*(?P<h>\d{1,2})\s*[:：]\s*(?P<m>\d{2})"
DT_FULL_RE = re.compile(r"(?:(?P<y>20\d{2})\s*年\s*)?(?P<mo>\d{1,2})\s*月\s*(?P<d>\d{1,2})\s*日\s*" + _TIME)
DT_RELATIVE_RE = re.compile(r"(?P<rel>昨天|前天)\s*" + _TIME)
DT_WEEKDAY_RE = re.compile(r"(?:星期|周)(?P<wd>[一二三四五六日天])\s*" + _TIME)
DT_TIME_ONLY_RE = re.compile(r"^\s*" + _TIME_STRICT + r"\s*$")
WEEKDAYS = {"一": 0, "二": 1, "三": 2, "四": 3, "五": 4, "六": 5, "日": 6, "天": 6}


@dataclass
class OcrLine:
    """一行 OCR 结果。x/y/w/h 为 0~1 的相对坐标，y 从窗口**顶部**往下量。"""

    text: str
    x: float = 0.0
    y: float = 0.0
    w: float = 0.0
    h: float = 0.0


@dataclass
class Card:
    amount: str
    when: datetime | None
    nth: int | None
    total: str | None
    line_index: int
    key: str = ""

    def describe(self) -> str:
        when = self.when.strftime("%m-%d %H:%M") if self.when else "时间未知"
        nth = f"第{self.nth}笔" if self.nth else "第?笔"
        return f"¥{self.amount} {when} {nth}"


def sort_lines(lines: list[OcrLine]) -> list[OcrLine]:
    """按从上到下、同一行从左到右排序（同一行的判定：纵向中心相差小于半个行高）。"""
    ordered = sorted(lines, key=lambda l: (l.y + l.h / 2, l.x))
    rows: list[list[OcrLine]] = []
    for line in ordered:
        center = line.y + line.h / 2
        if rows:
            last = rows[-1][0]
            if abs(center - (last.y + last.h / 2)) < max(min(line.h, last.h) / 2, 1e-6):
                rows[-1].append(line)
                continue
        rows.append([line])
    out: list[OcrLine] = []
    for row in rows:
        out.extend(sorted(row, key=lambda l: l.x))
    return out


def _money(raw: str) -> str | None:
    try:
        value = float(raw.replace(",", ".").replace("·", "."))
    except ValueError:
        return None
    return f"{value:.2f}" if value > 0 else None


def _hour(ampm: str | None, h: int) -> int:
    if ampm in ("下午", "晚上") and h < 12:
        return h + 12
    if ampm == "中午" and h < 11:
        return h + 12
    if ampm == "凌晨" and h == 12:
        return 0
    return h


def parse_chat_datetime(text: str, now: datetime) -> datetime | None:
    """解析微信聊天里的时间：「10月17日 20:37」「2026年10月17日 20:37」「昨天 20:37」「星期五 20:37」「20:37」「下午8:37」。"""
    t = (text or "").strip()
    m = DT_FULL_RE.search(t)
    if m:
        year = int(m.group("y")) if m.group("y") else now.year
        try:
            dt = datetime(year, int(m.group("mo")), int(m.group("d")),
                          _hour(m.group("ampm"), int(m.group("h"))), int(m.group("m")))
        except ValueError:
            return None
        if not m.group("y") and dt - now > timedelta(days=1):
            dt = dt.replace(year=year - 1)  # 跨年：12 月的消息在 1 月看
        return dt
    m = DT_RELATIVE_RE.search(t)
    if m:
        days = 1 if m.group("rel") == "昨天" else 2
        base = now - timedelta(days=days)
        return _at(base, m)
    m = DT_WEEKDAY_RE.search(t)
    if m:
        delta = (now.weekday() - WEEKDAYS[m.group("wd")]) % 7 or 7
        return _at(now - timedelta(days=delta), m)
    m = DT_TIME_ONLY_RE.search(t)
    if m:
        dt = _at(now, m)
        if dt is not None and dt - now > timedelta(minutes=10):
            dt -= timedelta(days=1)
        return dt
    return None


def _at(base: datetime, m: re.Match) -> datetime | None:
    try:
        return base.replace(hour=_hour(m.group("ampm"), int(m.group("h"))), minute=int(m.group("m")),
                            second=0, microsecond=0)
    except ValueError:
        return None


def parse_cards(lines: list[OcrLine], now: datetime) -> list[Card]:
    """把 OCR 行解析成「收款到账通知」卡片。

    - 以「收款到账通知」为锚点，卡片范围到下一个锚点或最多 14 行；
    - 时间取卡片内的时间行；卡片内没有时，沿用上方最近的时间分隔条
      （微信 5 分钟内的连续消息只显示一次时间）；
    - 金额取「收款金额」后面的第一个金额（同一行或下一行）；
    - 「今日第N笔收款，共计¥X」解析出 N 和合计；第 1 笔时合计应等于金额（不一致只告警）。
    """
    ordered = sort_lines(lines)
    anchor_x = [l.x for l in ordered if CARD_ANCHOR_RE.search(l.text)]
    if anchor_x:
        # 只看聊天内容区：去掉左侧会话列表（它的时间/预览会和卡片同一高度混在一起）。
        pane_left = min(anchor_x) - 0.05
        ordered = [l for l in ordered if l.x >= pane_left]
    texts = [l.text.strip() for l in ordered]
    anchors = [i for i, t in enumerate(texts) if CARD_ANCHOR_RE.search(t)]
    cards: list[Card] = []
    current_dt: datetime | None = None
    cursor = 0
    for idx, start in enumerate(anchors):
        for i in range(cursor, start):
            dt = parse_chat_datetime(texts[i], now)
            if dt is not None:
                current_dt = dt
        end = anchors[idx + 1] if idx + 1 < len(anchors) else len(texts)
        end = min(end, start + CARD_MAX_LINES)
        cursor = start
        region = texts[start + 1:end]

        when = current_dt
        amount = None
        nth = None
        total = None
        label_seen = False
        for t in region:
            if amount is None and AMOUNT_LABEL_RE.search(t):
                label_seen = True
                after = AMOUNT_LABEL_RE.split(t, maxsplit=1)[-1]
                m = MONEY_WITH_SIGN_RE.search(after) or MONEY_BARE_RE.search(after)
                if m:
                    amount = _money(m.group(1))
                continue
            if amount is None and label_seen:
                m = MONEY_BARE_RE.search(t) or MONEY_WITH_SIGN_RE.search(t)
                if m and not NTH_RE.search(t):
                    amount = _money(m.group(1))
                    continue
            if not NTH_RE.search(t) and not MONEY_WITH_SIGN_RE.search(t):
                dt = parse_chat_datetime(t, now)
                if dt is not None:
                    when = dt
                    continue
            if nth is None:
                mn = NTH_RE.search(t)
                if mn:
                    nth = int(mn.group(1))
                    mt = TOTAL_RE.search(t)
                    if mt:
                        total = _money(mt.group(1))
        if amount is None and not label_seen:
            for t in region:
                m = MONEY_BARE_RE.search(t)
                if m:
                    amount = _money(m.group(1))
                    break
        if amount is None and nth == 1 and total:
            amount = total
        if amount is None:
            continue
        if nth == 1 and total and total != amount:
            log(f"WARN: 卡片金额 ¥{amount} 与「今日第1笔 共计¥{total}」不一致，按收款金额上报")
        if when is not None:
            current_dt = when
        cards.append(Card(amount=amount, when=when, nth=nth, total=total, line_index=start))

    occurrences: Counter = Counter()
    for card in cards:
        day = card.when.strftime("%Y-%m-%d") if card.when else "?"
        hm = card.when.strftime("%H:%M") if card.when else "?"
        base = f"{day}|{hm}|{card.nth if card.nth else '-'}|{card.amount}"
        occurrences[base] += 1
        card.key = base if card.nth else f"{base}#{occurrences[base]}"
    return cards


def preview_amounts(lines: list[OcrLine]) -> list[str]:
    """聊天列表里「微信支付收款0.01元」预览：只作提示，不上报（没有时间信息）。"""
    out = []
    for l in lines:
        m = PREVIEW_RE.search(l.text.replace(" ", ""))
        if m:
            amt = _money(m.group(1))
            if amt:
                out.append(amt)
    return out


class OcrDeduper:
    """OCR 卡片去重：卡片身份 = (日期, 时间, 第N笔, 金额)，相同金额的不同卡片分别上报。

    - 首次运行（无状态）：第一次成功识别到文字时，把当前所有卡片记为已读、不上报（预热）；
    - 已读记录 3 天后清理；
    - 卡片时间早于 2 小时的不上报（仍记为已读）。
    """

    def __init__(self, state: dict | None = None):
        state = state or {}
        self.state: dict = {
            "version": 3,
            "warmed": bool(state.get("warmed", False)),
            "seen": dict(state.get("seen", {})),
        }

    def process(self, cards: list[Card], now_ts: float, now_dt: datetime, had_text: bool) -> list[Card]:
        seen: dict = self.state["seen"]
        for k, ts in list(seen.items()):
            if now_ts - float(ts) > OCR_SEEN_TTL_SECONDS:
                del seen[k]
        if not self.state["warmed"]:
            if not had_text:
                return []
            for c in cards:
                seen.setdefault(c.key, now_ts)
            self.state["warmed"] = True
            return []
        fresh: list[Card] = []
        for c in cards:
            if c.key in seen:
                continue
            seen[c.key] = now_ts
            if c.when is not None and (now_dt - c.when).total_seconds() > STALE_RECEIPT_SECONDS:
                log(f"跳过旧收款卡片 {c.describe()}（超过 2 小时）")
                continue
            fresh.append(c)
        return fresh


# ---------------------------------------------------------------------------
# 网络上报
# ---------------------------------------------------------------------------


def log(msg: str) -> None:
    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


def md5_hex(s: str) -> str:
    return hashlib.md5(s.encode("utf-8")).hexdigest()


def http_get(url: str, timeout: int = 10) -> tuple[int, str]:
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": "studywam-mac-listener/2"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", "replace")[:120]
    except urllib.error.HTTPError as exc:
        return exc.code, f"http_error:{exc.code}"
    except Exception as exc:
        return -1, f"network_error:{type(exc).__name__}"


def heart_url(scheme: str, host: str, key: str, t: str) -> str:
    return f"{scheme}://{host}/appHeart?t={t}&sign={md5_hex(t + key)}"


def push_url(scheme: str, host: str, key: str, price: str, t: str) -> str:
    sign = md5_hex(f"1{price}{t}{key}")
    params = urllib.parse.urlencode({"t": t, "type": "1", "price": price, "sign": sign})
    return f"{scheme}://{host}/appPush?{params}"


def now_ms() -> str:
    return str(int(time.time() * 1000))


def send_heart(scheme: str, host: str, key: str) -> bool:
    status, body = http_get(heart_url(scheme, host, key, now_ms()))
    ok = status == 200 and body.strip() == "success"
    if not ok:
        log(f"WARN: 心跳失败 -> {status} {body[:60]!r}（返回网页说明服务端还没上线监听接口；403 说明 key 不一致）")
    return ok


def send_push(scheme: str, host: str, key: str, price: str) -> bool:
    for attempt in range(3):
        status, body = http_get(push_url(scheme, host, key, price, now_ms()))
        if status == 200 and body.strip() == "success":
            log(f"上报到账 ¥{price} -> 成功")
            return True
        log(f"WARN: 上报到账 ¥{price} 第 {attempt + 1} 次失败 -> {status} {body[:60]!r}")
        time.sleep(3 * (attempt + 1))
    log(f"ERROR: 上报 ¥{price} 最终失败，请到后台人工核对这笔收款！")
    return False


# ---------------------------------------------------------------------------
# macOS 部分（pyobjc）
# ---------------------------------------------------------------------------

try:  # pragma: no cover - 只在 macOS 上可用
    from ApplicationServices import (  # type: ignore
        AXIsProcessTrusted,
        AXIsProcessTrustedWithOptions,
        AXUIElementCopyAttributeValue,
        AXUIElementCreateApplication,
        AXUIElementSetAttributeValue,
        kAXTrustedCheckOptionPrompt,
    )
    HAS_AX = True
except Exception:  # pragma: no cover
    HAS_AX = False

try:  # pragma: no cover
    from AppKit import NSWorkspace, NSRunningApplication  # type: ignore
    HAS_APPKIT = True
except Exception:  # pragma: no cover
    HAS_APPKIT = False


class MacAccessor(Accessor):  # pragma: no cover - 需要 macOS
    def attr(self, element: Any, name: str) -> Any:
        try:
            err, value = AXUIElementCopyAttributeValue(element, name, None)
        except Exception:
            return None
        if err != 0:
            return None
        return value


def ax_trusted(prompt: bool = False) -> bool:  # pragma: no cover
    if not HAS_AX:
        return False
    try:
        if prompt:
            return bool(AXIsProcessTrustedWithOptions({kAXTrustedCheckOptionPrompt: True}))
        return bool(AXIsProcessTrusted())
    except Exception:
        return False


@dataclass
class AppInfo:
    pid: int
    version: str = ""
    path: str = ""


def find_app(bundle_ids: Iterable[str], process_names: Iterable[str] = ()) -> AppInfo | None:  # pragma: no cover
    if HAS_APPKIT:
        for bid in bundle_ids:
            apps = NSRunningApplication.runningApplicationsWithBundleIdentifier_(bid)
            if apps and len(apps) > 0:
                app = apps[0]
                path = str(app.bundleURL().path()) if app.bundleURL() else ""
                return AppInfo(pid=int(app.processIdentifier()), version=app_version(path), path=path)
    for name in process_names:
        try:
            out = subprocess.run(["pgrep", "-x", name], capture_output=True, text=True, timeout=5).stdout
        except Exception:
            continue
        for line in out.split():
            if line.strip().isdigit():
                return AppInfo(pid=int(line.strip()))
    return None


def app_version(app_path: str) -> str:
    if not app_path:
        return ""
    try:
        with open(os.path.join(app_path, "Contents", "Info.plist"), "rb") as fh:
            info = plistlib.load(fh)
        return f"{info.get('CFBundleShortVersionString', '')} ({info.get('CFBundleVersion', '')})"
    except Exception:
        return ""


@dataclass
class SourceRead:
    source: str
    ok: bool
    tree: Node | None = None
    note: str = ""

    @property
    def texts(self) -> list[str]:
        return list(iter_texts(self.tree)) if self.tree else []

    @property
    def blocks(self) -> list[str]:
        return find_receipt_blocks(self.tree) if self.tree else []


def read_wechat_window(accessor: Accessor) -> SourceRead:  # pragma: no cover
    app = find_app(WECHAT_BUNDLE_IDS, WECHAT_PROCESS_NAMES)
    if app is None:
        return SourceRead(SOURCE_WINDOW, False, note="未找到微信进程（没打开或没登录）")
    element = AXUIElementCreateApplication(app.pid)
    # 部分跨平台框架（Chromium/Qt 等）需要先打开这个开关才暴露完整 AX 树；失败无害。
    for flag in ("AXManualAccessibility", "AXEnhancedUserInterface"):
        try:
            AXUIElementSetAttributeValue(element, flag, True)
        except Exception:
            pass
    windows = accessor.attr(element, "AXWindows") or []
    windows = list(windows) if windows else []
    if not windows:
        return SourceRead(SOURCE_WINDOW, False, note="微信没有可读窗口（窗口被关闭/最小化/在其他桌面？）")
    root = Node(role="AXApplication")
    minimized = 0
    for w in windows:
        if accessor.attr(w, "AXMinimized"):
            minimized += 1
        sub = build_tree(accessor, w)
        if sub is not None:
            root.children.append(sub)
    note = f"窗口 {len(windows)} 个，最小化 {minimized} 个"
    texts = list(iter_texts(root))
    if not texts:
        return SourceRead(SOURCE_WINDOW, False, root, note + "；读不到任何文字（窗口最小化，或该微信版本不暴露辅助功能文字）")
    return SourceRead(SOURCE_WINDOW, True, root, note)


def read_notification_banners(accessor: Accessor) -> SourceRead:  # pragma: no cover
    app = find_app((NOTIFICATION_CENTER_BUNDLE_ID,), ("NotificationCenter",))
    if app is None:
        return SourceRead(SOURCE_BANNER, False, note="未找到 NotificationCenter 进程")
    element = AXUIElementCreateApplication(app.pid)
    tree = build_tree(accessor, element)
    return SourceRead(SOURCE_BANNER, True, tree, "通知中心可读")


def keep_awake() -> subprocess.Popen | None:  # pragma: no cover
    """由本进程拉起 caffeinate -d -i -w <pid>：阻止显示器和系统空闲睡眠（截图需要显示器亮着），本进程退出时自动结束。

    不在 plist 里用 caffeinate 包一层，是因为那样辅助功能权限会记在 caffeinate 头上。
    """
    try:
        return subprocess.Popen(["/usr/bin/caffeinate", "-d", "-i", "-w", str(os.getpid())])
    except Exception as exc:
        log(f"WARN: 启动 caffeinate 失败（Mac 可能会睡眠）: {exc}")
        return None


# ---------------------------------------------------------------------------
# OCR 截取微信窗口（macOS：Quartz + Vision；截图只在内存里，不落盘）
# ---------------------------------------------------------------------------

try:  # pragma: no cover - 只在 macOS 上可用
    import objc  # type: ignore
    import Quartz  # type: ignore
    HAS_QUARTZ = True
except Exception:  # pragma: no cover
    HAS_QUARTZ = False

try:  # pragma: no cover
    import Vision  # type: ignore
    HAS_VISION = True
except Exception:  # pragma: no cover
    HAS_VISION = False

WECHAT_WINDOW_OWNERS = ("微信", "WeChat")


@dataclass
class WindowInfo:
    window_id: int
    owner: str
    width: int
    height: int
    onscreen: bool


@dataclass
class OcrRead:
    ok: bool
    note: str = ""
    window: WindowInfo | None = None
    lines: list[OcrLine] = field(default_factory=list)


def screen_capture_allowed(prompt: bool = False) -> bool:  # pragma: no cover
    if not HAS_QUARTZ:
        return False
    try:
        if Quartz.CGPreflightScreenCaptureAccess():
            return True
        if prompt:
            Quartz.CGRequestScreenCaptureAccess()
        return False
    except Exception:
        return True  # 旧系统没有这个 API：直接尝试截图


def find_wechat_window() -> WindowInfo | None:  # pragma: no cover
    """在所有窗口里找微信主窗口：属主是「微信/WeChat」、layer 0；优先在屏幕上、属于主进程，再取面积最大。"""
    app = find_app(WECHAT_BUNDLE_IDS, WECHAT_PROCESS_NAMES)
    pid = app.pid if app else None
    infos = Quartz.CGWindowListCopyWindowInfo(Quartz.kCGWindowListOptionAll, Quartz.kCGNullWindowID) or []
    best: WindowInfo | None = None
    best_rank: tuple = (-1, -1, 0)
    for info in infos:
        owner = str(info.get(Quartz.kCGWindowOwnerName, "") or "")
        owner_pid = info.get(Quartz.kCGWindowOwnerPID)
        if owner not in WECHAT_WINDOW_OWNERS and (pid is None or owner_pid != pid):
            continue
        if int(info.get(Quartz.kCGWindowLayer, 0) or 0) != 0:
            continue
        bounds = info.get(Quartz.kCGWindowBounds) or {}
        w = int(bounds.get("Width", 0) or 0)
        h = int(bounds.get("Height", 0) or 0)
        if w < 200 or h < 200:
            continue
        onscreen = bool(info.get(Quartz.kCGWindowIsOnscreen, False))
        # 微信有多个同尺寸的隐藏窗口（含 WeChatAppEx 小程序进程）：优先屏幕上的、主进程的，再比面积
        rank = (1 if onscreen else 0, 1 if (pid is not None and owner_pid == pid) else 0, w * h)
        if rank > best_rank:
            best_rank = rank
            best = WindowInfo(
                window_id=int(info.get(Quartz.kCGWindowNumber)),
                owner=owner,
                width=w,
                height=h,
                onscreen=onscreen,
            )
    return best


def ocr_wechat_window() -> OcrRead:  # pragma: no cover
    if not (HAS_QUARTZ and HAS_VISION):
        return OcrRead(False, "缺少 pyobjc Quartz/Vision → pip install -r requirements.txt")
    if not screen_capture_allowed():
        return OcrRead(False, "没有「屏幕录制」权限")
    with objc.autorelease_pool():
        win = find_wechat_window()
        if win is None:
            return OcrRead(False, "找不到微信主窗口（微信没打开/没登录/窗口被关闭）")
        if not win.onscreen:
            note_prefix = "微信窗口不在屏幕上（最小化或在其他桌面）；"
        else:
            note_prefix = ""
        image = Quartz.CGWindowListCreateImage(
            Quartz.CGRectNull,
            Quartz.kCGWindowListOptionIncludingWindow,
            win.window_id,
            Quartz.kCGWindowImageBoundsIgnoreFraming,
        )
        if image is None or Quartz.CGImageGetWidth(image) == 0:
            return OcrRead(False, note_prefix + "截图失败（屏幕锁定/显示器睡眠/权限失效？）", win)
        handler = Vision.VNImageRequestHandler.alloc().initWithCGImage_options_(image, None)
        request = Vision.VNRecognizeTextRequest.alloc().init()
        request.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelAccurate)
        request.setRecognitionLanguages_(["zh-Hans", "en-US"])
        request.setUsesLanguageCorrection_(True)
        ok, err = handler.performRequests_error_([request], None)
        if not ok:
            return OcrRead(False, note_prefix + f"OCR 失败: {err}", win)
        lines: list[OcrLine] = []
        for obs in request.results() or []:
            cands = obs.topCandidates_(1)
            if not cands:
                continue
            text = str(cands[0].string())
            box = obs.boundingBox()  # 相对坐标，原点在左下
            x, y = float(box.origin.x), float(box.origin.y)
            w, h = float(box.size.width), float(box.size.height)
            lines.append(OcrLine(text=text, x=x, y=1.0 - y - h, w=w, h=h))
        if not lines:
            return OcrRead(False, note_prefix + "截图是空白，没识别到任何文字（窗口最小化/锁屏/显示器睡眠？）", win)
        return OcrRead(True, note_prefix + f"识别 {len(lines)} 行", win, lines)


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def load_config_file(path: Path = CONFIG_FILE) -> dict:
    cfg: dict = {}
    try:
        mode = path.stat().st_mode & 0o077
        if mode:
            log(f"WARN: {path} 权限过宽，建议执行 chmod 600 {path}")
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            cfg[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    return cfg


def handle_new_blocks(
    deduper: Deduper,
    source: str,
    new_blocks: list[str],
    push: Callable[[str], bool],
    dry_run: bool,
    now: float,
) -> list[str]:
    """把新消息转成金额并上报；返回实际（或干跑时将要）上报的金额列表。"""
    pushed: list[str] = []
    for text in new_blocks:
        amount = extract_amount(text)
        if amount is None:
            continue
        when = receipt_datetime(text)
        if when is not None and now - when.timestamp() > STALE_RECEIPT_SECONDS:
            log(f"跳过旧收款消息（{when:%Y-%m-%d %H:%M}）¥{amount}")
            continue
        if not deduper.should_push(amount, now):
            log(f"跳过 ¥{amount}：{CROSS_SOURCE_DEDUP_SECONDS} 秒内已上报过同一金额（横幅和窗口重复）")
            continue
        log(f"[{source}] 识别到收款 ¥{amount}：{redact(text)[:80]!r}")
        pushed.append(amount)
        if not dry_run:
            push(amount)
    return pushed


def run_diagnose(show_all: bool, with_ax: bool, with_banners: bool) -> int:  # pragma: no cover
    print("=== StudyWAM Mac 微信监听自检（OCR 主来源）===")
    print(f"Python: {sys.version.split()[0]}  ({sys.executable})")
    print(f"真实 Python 程序（授权给它）: {os.path.realpath(sys.executable)}")
    print(f"pyobjc Quartz: {'已安装' if HAS_QUARTZ else '未安装'}   Vision: {'已安装' if HAS_VISION else '未安装'}"
          f"   AppKit: {'已安装' if HAS_APPKIT else '未安装'}")
    if not (HAS_QUARTZ and HAS_VISION):
        print("→ 运行 setup.sh 或 pip install -r requirements.txt")
        return 2
    allowed = screen_capture_allowed(prompt=True)
    print(f"屏幕录制权限: {'已授权' if allowed else '未授权 → 系统设置 › 隐私与安全性 › 屏幕与系统录音，打开上面这个 Python'}")
    print("  （注意：在终端里手动运行时，权限算在「终端」头上；后台 LaunchAgent 运行时算在 Python 头上。）")
    app = find_app(WECHAT_BUNDLE_IDS, WECHAT_PROCESS_NAMES)
    print(f"微信进程: {'运行中 pid=%d 版本=%s' % (app.pid, app.version or '未知') if app else '未运行'}")
    win = find_wechat_window() if HAS_QUARTZ else None
    if win:
        print(f"微信主窗口: id={win.window_id} 属主={win.owner} 尺寸={win.width}x{win.height} "
              f"{'在屏幕上' if win.onscreen else '不在屏幕上（最小化/其他桌面）'}")
    else:
        print("微信主窗口: 没找到")
    res = ocr_wechat_window()
    print(f"\nOCR: {'成功' if res.ok else '失败'}；{res.note}")
    now = datetime.now()
    cards = parse_cards(res.lines, now) if res.lines else []
    print(f"OCR 行数 {len(res.lines)}，识别到收款卡片 {len(cards)} 张")
    for c in cards:
        age = f"{(now - c.when).total_seconds() / 60:.0f} 分钟前" if c.when else "时间未知"
        print(f"  [卡片] {c.describe()}  合计={c.total or '?'}  ({age})  key={c.key}")
    hints = preview_amounts(res.lines)
    if hints:
        print(f"会话列表预览里的收款金额（仅提示，不上报）: {', '.join(hints)}")
    limit = 400 if show_all else 80
    for l in sort_lines(res.lines)[:limit]:
        print(f"  · ({l.x:.2f},{l.y:.2f}) {redact(l.text, show_all)[:100]}")
    if with_ax or with_banners:
        if not HAS_AX:
            print("\n辅助功能来源：缺少 ApplicationServices")
        elif not ax_trusted(prompt=True):
            print("\n辅助功能来源：未授权（可选来源，不影响 OCR）")
        else:
            accessor = MacAccessor()
            readers = ([read_wechat_window] if with_ax else []) + ([read_notification_banners] if with_banners else [])
            for reader in readers:
                r = reader(accessor)
                print(f"\n--- 可选来源 {r.source}: {'可读' if r.ok else '不可读'}；{r.note}；"
                      f"文字 {len(r.texts)} 段，收款 {len(r.blocks)} 条")
    print("\n说明：• 表示已隐藏的文字（非收款内容）。想看原文（只在自己电脑上看）加 --show-all。")
    return 0 if res.ok else 3


def main(argv: list[str] | None = None) -> int:
    file_cfg = load_config_file()
    p = argparse.ArgumentParser(description="Mac 微信到账监听 v3（OCR 主来源，vmq 协议上报）")
    p.add_argument("--host", default=os.environ.get("LISTEN_HOST", file_cfg.get("LISTEN_HOST", "studywam.com")))
    p.add_argument("--key", default=os.environ.get("LISTEN_KEY", file_cfg.get("LISTEN_KEY", "")))
    p.add_argument("--scheme", default=os.environ.get("LISTEN_SCHEME", file_cfg.get("LISTEN_SCHEME", "https")),
                   choices=("https", "http"))
    p.add_argument("--interval", type=float, default=POLL_INTERVAL, help="扫描间隔秒数（默认 3）")
    p.add_argument("--once", action="store_true", help="只扫描一次并退出（调试用）")
    p.add_argument("--dry-run", action="store_true", help="只打印识别结果，不上报、不发心跳、不落盘")
    p.add_argument("--test-push", metavar="AMOUNT", help="发送一笔测试上报（如 0.01），验证 key 与服务端")
    p.add_argument("--diagnose", action="store_true", help="自检：屏幕录制权限、微信窗口、OCR 行数与收款卡片（脱敏）")
    p.add_argument("--show-all", action="store_true", help="配合 --diagnose：显示原文（只在本机查看）")
    p.add_argument("--with-ax", action="store_true", help="额外启用辅助功能读取微信窗口（可选，微信 4.x 基本读不到）")
    p.add_argument("--with-banners", action="store_true", help="额外启用读取系统通知横幅（可选）")
    p.add_argument("--no-banners", action="store_true", help=argparse.SUPPRESS)  # 兼容旧参数，已默认关闭
    args = p.parse_args(argv)

    if args.diagnose:
        return run_diagnose(args.show_all, args.with_ax, args.with_banners)

    host = args.host.strip().removeprefix("http://").removeprefix("https://").rstrip("/")
    key = args.key.strip()
    if not host or not key:
        log(f"ERROR: 缺少 host/key。运行 setup.sh，或写配置文件 {CONFIG_FILE}（LISTEN_KEY=...）。")
        return 2

    if args.test_push:
        price = f"{float(args.test_push):.2f}"
        log(f"发送测试上报 ¥{price}（服务端没有对应订单时只记一条未匹配日志）…")
        return 0 if send_push(args.scheme, host, key, price) else 1

    if not (HAS_QUARTZ and HAS_VISION):
        log("ERROR: 缺少 pyobjc Quartz/Vision，请运行 setup.sh 或 pip install -r requirements.txt")
        return 2

    caffeinate = None if (args.once or args.dry_run) else keep_awake()
    ocr_state = load_state(OCR_STATE_FILE)
    ocr_dedup = OcrDeduper(ocr_state)
    if ocr_state is None:
        log("首次运行：当前窗口里已有的收款卡片只记为已读、不上报（预热）。")
    use_ax = (args.with_ax or args.with_banners) and HAS_AX
    ax_dedup = Deduper(load_state()) if use_ax else None
    accessor = MacAccessor() if use_ax else None
    log(f"启动监听 {args.scheme}://{host}（type=1 微信，OCR 主来源"
        f"{'，+辅助功能' if args.with_ax else ''}{'，+通知横幅' if args.with_banners else ''}），dry_run={args.dry_run}")

    last_heart = 0.0
    last_ocr_ok = 0.0
    last_warn = 0.0
    last_chat_warn = 0.0
    prompted = False
    try:
        while True:
            now = time.time()
            now_dt = datetime.now()

            if not screen_capture_allowed(prompt=not prompted):
                prompted = True
                if now - last_warn > 60:
                    log("ERROR: !!! 没有「屏幕录制」权限。系统设置 › 隐私与安全性 › 屏幕与系统录音 → 打开 "
                        f"{os.path.realpath(sys.executable)}，然后重启本服务。不发心跳。")
                    last_warn = now
                if args.once:
                    return 3
                time.sleep(max(args.interval, 1) * 5)
                continue

            res = ocr_wechat_window()
            if res.ok and len(res.lines) >= OCR_MIN_LINES_FOR_HEALTH:
                last_ocr_ok = now
                if not any("收款助手" in l.text or CARD_ANCHOR_RE.search(l.text) for l in res.lines) \
                        and now - last_chat_warn > 300:
                    log("WARN: 微信窗口里没看到「微信收款助手」/收款卡片，请把微信停在「微信收款助手」对话。")
                    last_chat_warn = now
                cards = parse_cards(res.lines, now_dt)
                for card in ocr_dedup.process(cards, now, now_dt, had_text=True):
                    log(f"[OCR] 识别到新收款卡片 {card.describe()}")
                    if ax_dedup is not None:
                        ax_dedup.recent_pushes[card.amount] = now  # 让可选来源别重复报同一笔
                    if not args.dry_run:
                        send_push(args.scheme, host, key, card.amount)
                if not args.dry_run:
                    save_state(ocr_dedup.state, OCR_STATE_FILE)
            elif now - last_warn > 60:
                log(f"WARN: !!! 读不到微信窗口：{res.note}。请保持微信打开在「微信收款助手」，"
                    "窗口不要最小化，屏幕不要锁定。不发心跳。")
                last_warn = now

            if use_ax and ax_trusted():
                reads = ([read_wechat_window(accessor)] if args.with_ax else []) + \
                        ([read_notification_banners(accessor)] if args.with_banners else [])
                for r in reads:
                    if r.ok:
                        new_blocks = ax_dedup.process(r.source, r.blocks, now)
                        handle_new_blocks(ax_dedup, r.source, new_blocks,
                                          lambda amount: send_push(args.scheme, host, key, amount),
                                          args.dry_run, now)
                if not args.dry_run:
                    save_state(ax_dedup.state)

            healthy = now - last_ocr_ok <= OCR_HEALTH_WINDOW_SECONDS and last_ocr_ok > 0
            if healthy and not args.dry_run and now - last_heart >= HEARTBEAT_INTERVAL:
                send_heart(args.scheme, host, key)
                last_heart = now

            if args.once:
                break
            time.sleep(args.interval)
    finally:
        if caffeinate is not None:
            caffeinate.terminate()
    return 0


if __name__ == "__main__":
    sys.exit(main())
