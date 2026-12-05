# -*- coding: utf-8 -*-
"""mac-wechat-listener.py 的单元测试：不需要 macOS（AX 用假数据模拟）。

运行：python3 -m unittest discover -s scripts/payment-listen/tests -v
"""

import importlib.util
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("listener", HERE.parent / "mac-wechat-listener.py")
L = importlib.util.module_from_spec(SPEC)
sys.modules["listener"] = L
SPEC.loader.exec_module(L)


class FakeAccessor(L.Accessor):
    """假 AX：元素是 dict，属性直接从 dict 里取。"""

    def attr(self, element, name):
        return element.get(name)


def text(value, role="AXStaticText"):
    return {"AXRole": role, "AXValue": value}


def group(*children, role="AXGroup", **attrs):
    d = {"AXRole": role, "AXChildren": list(children)}
    d.update(attrs)
    return d


class AmountParsingTest(unittest.TestCase):
    def test_formats(self):
        cases = {
            "微信支付 收款到账 ¥0.01": "0.01",
            "微信支付收款到账￥12.5": "12.50",
            "微信支付收款0.01元(朋友到店)": "0.01",
            "微信收款助手 收款0.88": "0.88",
            "二维码收款 到账 50.37元": "50.37",
            "收款到账通知 收款金额：￥49.91 汇总：今日第2笔收款，共计¥99.82": "49.91",
            "微信支付 收款到账 ¥ 1,019.90": "1019.90",
            "微信支付 收款通知 收款金额 ¥19.93 到账时间 2026-10-17 20:01:02": "19.93",
        }
        for src, want in cases.items():
            with self.subTest(src=src):
                self.assertEqual(L.extract_amount(src), want)

    def test_rejects(self):
        for src in [
            "微信支付 支付成功 ¥9.90",          # 自己付款
            "微信支付 退款到账 ¥9.90",          # 退款
            "张三: 晚上吃饭吗 8.50元",          # 普通聊天
            "收款到账通知",                    # 没有金额
            "微信支付 收款到账 ¥0.00",          # 0 元
            "",
        ]:
            with self.subTest(src=src):
                self.assertIsNone(L.extract_amount(src))

    def test_datetime(self):
        dt = L.receipt_datetime("收款到账 ¥1.01 到账时间 2026-10-17 20:01:02")
        self.assertEqual(dt, datetime(2026, 10, 17, 20, 1, 2))
        self.assertEqual(L.receipt_datetime("2026年10月7日 9:05 收款"), datetime(2026, 10, 7, 9, 5))
        self.assertIsNone(L.receipt_datetime("收款到账 ¥1.01"))

    def test_redact(self):
        out = L.redact("张三 微信支付收款到账¥0.01")
        self.assertNotIn("张", out)
        self.assertIn("微信支付", out)
        self.assertIn("¥0.01", out)


class AxTreeTest(unittest.TestCase):
    def test_split_text_nodes_joined_within_message(self):
        win = group(
            group(text("张三"), text("今晚 8.50元 吃饭"), role="AXRow"),
            group(text("微信支付"), text("收款到账通知"), group(text("收款金额"), text("¥0.37")), role="AXRow"),
            group(text("微信支付"), text("收款到账"), text("￥19.42"), role="AXRow"),
            role="AXWindow",
        )
        tree = L.build_tree(FakeAccessor(), win)
        blocks = L.find_receipt_blocks(tree)
        self.assertEqual([L.extract_amount(b) for b in blocks], ["0.37", "19.42"])

    def test_title_and_description_attributes(self):
        win = group(
            {"AXRole": "AXButton", "AXTitle": "微信支付", "AXDescription": "收款到账 ¥5.55"},
            role="AXWindow",
        )
        blocks = L.find_receipt_blocks(L.build_tree(FakeAccessor(), win))
        self.assertEqual([L.extract_amount(b) for b in blocks], ["5.55"])

    def test_whole_window_not_merged_into_one_fake_message(self):
        # 关键词和金额分散在很多条不相关消息里：不应拼成一条收款。
        rows = [group(text(f"消息{i}"), role="AXRow") for i in range(40)]
        rows[3] = group(text("微信支付 有新的活动"), role="AXRow")
        rows[30] = group(text("收款 记得还我 12.00元"), role="AXRow")
        tree = L.build_tree(FakeAccessor(), group(*rows, role="AXWindow"))
        self.assertEqual(L.find_receipt_blocks(tree), [])

    def test_depth_limit(self):
        node = text("微信支付 收款到账 ¥1.11")
        for _ in range(L.AX_MAX_DEPTH + 10):
            node = group(node)
        tree = L.build_tree(FakeAccessor(), node)
        self.assertEqual(L.find_receipt_blocks(tree), [])  # 太深的被截断，不会崩


class DedupTest(unittest.TestCase):
    A = "微信支付 收款到账 ¥0.37"
    B = "微信支付 收款到账 ¥19.42"

    def test_warmup_marks_existing_without_push(self):
        d = L.Deduper(None)
        self.assertTrue(d.is_empty)
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.B], 1000), [])
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.B], 1003), [])

    def test_empty_first_snapshot_does_not_warm(self):
        d = L.Deduper(None)
        self.assertEqual(d.process(L.SOURCE_WINDOW, [], 1000), [])
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A], 1003), [])  # 第一次非空才预热

    def test_new_message_reported_once(self):
        d = L.Deduper(None)
        d.process(L.SOURCE_WINDOW, [self.A], 1000)
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.B], 1003), [self.B])
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.B], 1006), [])

    def test_identical_text_later_still_reported(self):
        d = L.Deduper(None)
        d.process(L.SOURCE_WINDOW, [self.A], 1000)
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.A], 5000), [self.A])
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.A, self.A], 9000), [self.A])

    def test_scroll_out_and_back_not_reported(self):
        d = L.Deduper(None)
        d.process(L.SOURCE_WINDOW, [self.A, self.B], 1000)
        d.process(L.SOURCE_WINDOW, [self.B], 1003)          # A 滚出可视区
        self.assertEqual(d.process(L.SOURCE_WINDOW, [self.A, self.B], 1006), [])

    def test_banner_reappearing_counts_as_new(self):
        d = L.Deduper(None)
        d.process(L.SOURCE_BANNER, [self.A], 1000)          # 预热
        self.assertEqual(d.process(L.SOURCE_BANNER, [], 1003), [])
        self.assertEqual(d.process(L.SOURCE_BANNER, [self.A], 90000), [self.A])
        self.assertEqual(d.process(L.SOURCE_BANNER, [self.A], 90003), [])  # 同一横幅还在 → 不重复

    def test_cross_source_same_amount_within_window(self):
        d = L.Deduper(None)
        self.assertTrue(d.should_push("0.37", 1000))
        self.assertFalse(d.should_push("0.37", 1050))
        self.assertTrue(d.should_push("0.37", 1000 + L.CROSS_SOURCE_DEDUP_SECONDS + 1))

    def test_state_persist_roundtrip(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "state.json"
            self.assertIsNone(L.load_state(path))
            d = L.Deduper(None)
            d.process(L.SOURCE_WINDOW, [self.A], 1000)
            L.save_state(d.state, path)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            d2 = L.Deduper(L.load_state(path))
            self.assertFalse(d2.is_empty)
            self.assertEqual(d2.process(L.SOURCE_WINDOW, [self.A], 1003), [])
            self.assertEqual(d2.process(L.SOURCE_WINDOW, [self.A, self.B], 1006), [self.B])

    def test_old_entries_pruned(self):
        d = L.Deduper(None)
        d.process(L.SOURCE_WINDOW, [self.A, self.B], 0)
        d.process(L.SOURCE_WINDOW, [self.B], L.ENTRY_TTL_SECONDS + 10)
        entries = d.state["sources"][L.SOURCE_WINDOW]["entries"]
        self.assertEqual(len(entries), 1)


class HandleNewBlocksTest(unittest.TestCase):
    def test_push_and_stale_and_dry_run(self):
        d = L.Deduper(None)
        pushed = []
        now = time.time()
        old = (datetime.now() - timedelta(hours=5)).strftime("%Y-%m-%d %H:%M:%S")
        blocks = [
            "微信支付 收款到账 ¥0.37",
            f"微信支付 收款到账 ¥0.38 到账时间 {old}",   # 旧消息 → 跳过
            "微信支付 收款到账 ￥0.37",                  # 120 秒内同金额 → 跳过
        ]
        got = L.handle_new_blocks(d, L.SOURCE_WINDOW, blocks, lambda a: pushed.append(a) or True, False, now)
        self.assertEqual(got, ["0.37"])
        self.assertEqual(pushed, ["0.37"])
        pushed.clear()
        got = L.handle_new_blocks(L.Deduper(None), L.SOURCE_WINDOW, blocks[:1], lambda a: pushed.append(a), True, now)
        self.assertEqual(got, ["0.37"])
        self.assertEqual(pushed, [])  # 干跑不上报


class SignatureTest(unittest.TestCase):
    def test_urls_match_vmq_protocol(self):
        url = L.push_url("https", "studywam.com", "k", "0.37", "1700000000000")
        self.assertIn("type=1", url)
        self.assertIn("price=0.37", url)
        self.assertIn("sign=" + L.md5_hex("10.371700000000000k"), url)
        self.assertTrue(url.startswith("https://studywam.com/appPush?"))
        h = L.heart_url("http", "studywam.com", "k", "1700000000000")
        self.assertEqual(h, "http://studywam.com/appHeart?t=1700000000000&sign=" + L.md5_hex("1700000000000k"))


if __name__ == "__main__":
    unittest.main()
