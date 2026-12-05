import { useCallback, useMemo } from "react";
import { useAuth } from "../auth/AuthContext.tsx";
import { supabase } from "../auth/supabase.ts";
import { MEMORY_SETTINGS_KEY, parseMemorySettings, type MemorySettings } from "../../shared/memorySettings.ts";

/** 账号里的记忆开关（原始值）和保存方法。写法同 LearningStageSettings：先 updateUser，再 refreshSession，
 * 因为服务端读的是 JWT 里的 user_metadata。 */
export default function useMemorySettings() {
  const { user } = useAuth();
  const metadata = user?.user_metadata;
  const reference = parseMemorySettings(metadata).reference, generate = parseMemorySettings(metadata).generate;
  const value = useMemo<MemorySettings>(() => ({ reference, generate }), [reference, generate]);
  const save = useCallback(async (next: MemorySettings) => {
    if (!supabase) throw new Error("memory_settings_unavailable");
    const { error } = await supabase.auth.updateUser({ data: { [MEMORY_SETTINGS_KEY]: { reference: next.reference, generate: next.generate } } });
    if (error) throw error;
    // 刷新失败不影响已保存的资料，自动刷新会重试。
    try { await supabase.auth.refreshSession(); } catch { /* Best effort. */ }
  }, []);
  return { value, save, available: Boolean(user && supabase) };
}
