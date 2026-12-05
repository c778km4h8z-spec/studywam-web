# -*- coding: utf-8 -*-
"""OCR 收款卡片解析与去重测试（不需要 macOS：OCR 结果用假数据模拟）。

运行：python3 -m unittest discover -s scripts/payment-listen/tests -v
"""

import importlib.util
import random
import sys
import unittest
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("listener_ocr", HERE.parent / "mac-wechat-listener.py")
L = importlib.util.module_from_spec(SPEC)
sys.modules["listener_ocr"] = L
SPEC.loader.exec_module(L)

NOW = datetime(2026, 10, 17, 20, 40, 0)


def line(text, x, y, w=0.2, h=0.02):
    return L.OcrLine(text=text, x=x, y=y, w=w, h=h)


def albert_lines(dy=0.0, time_text="10月17日 20:37", amount_text="¥0.01",
                 summary="今日第1笔收款，共计¥0.01", anchor="收款到账通知", with_time=True):
    """Albert Mac 实测的 OCR 行（含识别噪声），右侧聊天区一张卡片 + 左侧会话列表。"""
    out = [
        line("微信收款助手", 0.08, 0.10),
        line("微信支付收款0.01元（朋友", 0.08, 0.13),
        line("20:39", 0.25, 0.25 + dy),  # 左侧会话列表的时间，和卡片同一高度，不能被当成卡片时间
    ]
    if with_time:
        out.append(line(time_text, 0.55, 0.18 + dy))
    out += [
        line("1 个人收款服务", 0.40, 0.22 + dy),
        line(anchor, 0.40, 0.25 + dy),
        line("收款金额", 0.40, 0.30 + dy),
        line(amount_text, 0.40, 0.34 + dy),
        line(summary, 0.40, 0.40 + dy),
        line("心收款成功，已存入零钱。点击可查着详情", 0.40, 0.45 + dy),
    ]
    return out


class CardParserTest(unittest.TestCase):
    def test_albert_exact_lines(self):
        cards = L.parse_cards(albert_lines(), NOW)
        self.assertEqual(len(cards), 1)
        c = cards[0]
        self.assertEqual(c.amount, "0.01")
        self.assertEqual(c.when, datetime(2026, 10, 17, 20, 37))
        self.assertEqual(c.nth, 1)
        self.assertEqual(c.total, "0.01")
        self.assertEqual(c.key, "2026-10-17|20:37|1|0.01")

    def test_order_independent(self):
        lines = albert_lines()
        random.Random(7).shuffle(lines)
        self.assertEqual(L.parse_cards(lines, NOW)[0].key, "2026-10-17|20:37|1|0.01")

    def test_ocr_noise_variants(self):
        variants = [
            dict(amount_text="Y 0.01"),
            dict(amount_text="¥ 0.01"),
            dict(amount_text="￥0.01"),
            dict(amount_text="0.01"),           # ¥ 丢了：不能被当成 0 点 01 分
            dict(amount_text="¥0,01"),          # 小数点认成逗号
            dict(anchor="收款到账通如"),
            dict(time_text="10月17日20：37"),
            dict(summary="今日第 1 笔收款,共计 Y0.01"),
        ]
        for v in variants:
            with self.subTest(v=v):
                cards = L.parse_cards(albert_lines(**v), NOW)
                self.assertEqual(len(cards), 1)
                self.assertEqual(cards[0].amount, "0.01")
                self.assertEqual(cards[0].when, datetime(2026, 10, 17, 20, 37))
                self.assertEqual(cards[0].nth, 1)

    def test_amount_on_label_line(self):
        lines = [line("10月17日 20:37", 0.55, 0.1), line("收款到账通知", 0.4, 0.2),
                 line("收款金额 ￥12.34", 0.4, 0.25), line("今日第3笔收款，共计¥30.00", 0.4, 0.3)]
        c = L.parse_cards(lines, NOW)[0]
        self.assertEqual((c.amount, c.nth, c.total), ("12.34", 3, "30.00"))

    def test_first_card_amount_falls_back_to_total(self):
        lines = [line("20:37", 0.55, 0.1), line("收款到账通知", 0.4, 0.2),
                 line("收款金额", 0.4, 0.25), line("今日第1笔收款，共计¥0.37", 0.4, 0.3)]
        self.assertEqual(L.parse_cards(lines, NOW)[0].amount, "0.37")

    def test_two_cards_same_amount_inherit_time(self):
        # 第二张卡片 5 分钟内，微信不再显示时间分隔条 → 沿用上面的时间；第N笔不同 → 两张都算。
        lines = albert_lines() + albert_lines(dy=0.4, with_time=False, summary="今日第2笔收款，共计¥0.02")
        cards = L.parse_cards(lines, NOW)
        self.assertEqual([c.key for c in cards], ["2026-10-17|20:37|1|0.01", "2026-10-17|20:37|2|0.01"])

    def test_missing_nth_uses_occurrence(self):
        lines = (albert_lines(summary="（识别失败）") + albert_lines(dy=0.4, with_time=False, summary="……"))
        cards = L.parse_cards(lines, NOW)
        self.assertEqual([c.key for c in cards], ["2026-10-17|20:37|-|0.01#1", "2026-10-17|20:37|-|0.01#2"])

    def test_no_card_without_amount(self):
        lines = [line("收款到账通知", 0.4, 0.2), line("点击查看详情", 0.4, 0.25)]
        self.assertEqual(L.parse_cards(lines, NOW), [])

    def test_datetime_formats(self):
        P = L.parse_chat_datetime
        self.assertEqual(P("10月17日 20:37", NOW), datetime(2026, 10, 17, 20, 37))
        self.assertEqual(P("2025年12月31日 23:59", NOW), datetime(2025, 12, 31, 23, 59))
        self.assertEqual(P("昨天 23:10", NOW), datetime(2026, 10, 16, 23, 10))
        self.assertEqual(P("星期五 20:37", NOW), datetime(2026, 10, 16, 20, 37))  # NOW 是星期六
        self.assertEqual(P("下午8:37", NOW), datetime(2026, 10, 17, 20, 37))
        self.assertEqual(P("20:37", NOW), datetime(2026, 10, 17, 20, 37))
        self.assertEqual(P("23:50", NOW), datetime(2026, 10, 16, 23, 50))  # 比现在晚 → 是昨天
        self.assertEqual(P("12月31日 23:59", datetime(2027, 1, 1, 0, 5)), datetime(2026, 12, 31, 23, 59))
        self.assertIsNone(P("0.01", NOW))
        self.assertIsNone(P("¥0.01", NOW))

    def test_preview_hint_only(self):
        self.assertEqual(L.preview_amounts(albert_lines()), ["0.01"])


class OcrDedupTest(unittest.TestCase):
    def scan(self, d, lines, ts, now=NOW):
        return d.process(L.parse_cards(lines, now), ts, now, had_text=True)

    def test_warmup_then_dedup_across_scans(self):
        d = L.OcrDeduper(None)
        self.assertEqual(self.scan(d, albert_lines(), 1000), [])       # 预热：已有卡片不报
        self.assertEqual(self.scan(d, albert_lines(), 1003), [])
        new = albert_lines() + albert_lines(dy=0.4, with_time=False, summary="今日第2笔收款，共计¥0.02")
        got = self.scan(d, new, 1006)
        self.assertEqual([c.key for c in got], ["2026-10-17|20:37|2|0.01"])  # 同金额第 2 笔照样上报
        self.assertEqual(self.scan(d, new, 1009), [])                  # 下一轮不重复

    def test_warmup_waits_for_text(self):
        d = L.OcrDeduper(None)
        self.assertEqual(d.process([], 1000, NOW, had_text=False), [])
        self.assertFalse(d.state["warmed"])
        self.assertEqual(d.process([], 1003, NOW, had_text=True), [])
        self.assertTrue(d.state["warmed"])
        self.assertEqual(len(self.scan(d, albert_lines(), 1006)), 1)    # 预热后出现的新卡片要上报

    def test_old_card_ignored(self):
        d = L.OcrDeduper({"warmed": True, "seen": {}})
        old = albert_lines(time_text="10月17日 15:00")
        self.assertEqual(self.scan(d, old, 1000), [])
        self.assertIn("2026-10-17|15:00|1|0.01", d.state["seen"])      # 记为已读

    def test_state_roundtrip_and_prune(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "s.json"
            d = L.OcrDeduper(None)
            self.scan(d, albert_lines(), 1000)
            L.save_state(d.state, path)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            d2 = L.OcrDeduper(L.load_state(path))
            self.assertEqual(self.scan(d2, albert_lines(), 1003), [])
            d2.process([], 1000 + L.OCR_SEEN_TTL_SECONDS + 1, NOW, had_text=True)
            self.assertEqual(d2.state["seen"], {})                       # 3 天后清理


if __name__ == "__main__":
    unittest.main()
