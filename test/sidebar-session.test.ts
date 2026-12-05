import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// 侧栏「本次会话」卡与它的数据来源 buildSidebarSession 已删除（用户 2026-10-25：和对话重复）。
test('sidebar session data source is gone and App no longer builds it', () => {
  assert.equal(existsSync(new URL('../src/app/runtime/sidebarSession.ts', import.meta.url)), false);
  assert.doesNotMatch(readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8'), /buildSidebarSession|sidebarSession/);
});
