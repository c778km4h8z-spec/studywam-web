#!/usr/bin/env bash
# StudyWAM Mac 微信监听：一键安装 / 更新。
# 做的事：建 Python 虚拟环境 → 装依赖 → 写配置（key 隐藏输入，chmod 600）→ 生成并加载 LaunchAgent。
# 用法：bash scripts/payment-listen/setup.sh          （可以重复运行；已有 key 时可直接回车保留）
#       bash scripts/payment-listen/setup.sh --uninstall
set -euo pipefail

LABEL="com.studywam.payment-listen"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$SCRIPT_DIR/mac-wechat-listener.py"
VENV="$HOME/.venvs/studywam-payment-listen"
CONF_DIR="$HOME/.config"
CONF="$CONF_DIR/studywam-payment-listen.conf"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
GUI="gui/$(id -u)"

say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*"; }

if [[ "$(uname)" != "Darwin" ]]; then
  echo "只能在 macOS 上运行。"; exit 1
fi

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "$GUI/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  say "已停止并移除开机自启。配置 $CONF 与虚拟环境 $VENV 保留（需要可手动删除）。"
  exit 0
fi

# 1) 找 Python 3.12（顺序：$PYTHON 环境变量 → 已有虚拟环境 → Homebrew → uv）
PY=""
if [[ -n "${PYTHON:-}" ]]; then
  PY="$PYTHON"
elif [[ -x "$VENV/bin/python" ]]; then
  PY="$VENV/bin/python"   # 已有虚拟环境（可能是 uv 建的）直接复用
else
  for c in /opt/homebrew/bin/python3.12 /usr/local/bin/python3.12 "$(command -v python3.12 2>/dev/null || true)"; do
    if [[ -n "$c" && -x "$c" ]]; then PY="$c"; break; fi
  done
  if [[ -z "$PY" ]] && command -v uv >/dev/null 2>&1; then
    PY="$(uv python find 3.12 2>/dev/null || true)"
  fi
  if [[ -z "$PY" ]]; then
    for c in "$HOME"/.local/share/uv/python/cpython-3.12*/bin/python3.12; do
      if [[ -x "$c" ]]; then PY="$c"; break; fi
    done
  fi
  if [[ -z "$PY" ]] && command -v brew >/dev/null 2>&1; then
    read -r -p "没找到 python3.12，现在用 Homebrew 安装吗？[y/N] " ans
    if [[ "$ans" =~ ^[Yy]$ ]]; then
      brew install python@3.12
      PY="$(brew --prefix python@3.12)/bin/python3.12"
    fi
  fi
fi
if [[ -z "$PY" || ! -x "$PY" ]]; then
  echo "需要 Python 3.12：brew install python@3.12，或 uv python install 3.12，"
  echo "或指定路径：PYTHON=/path/to/python3.12 bash scripts/payment-listen/setup.sh"
  exit 1
fi
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || { echo "Python 版本太低（需要 3.10+）：$PY"; exit 1; }
say "使用 Python：$PY"

# 2) 虚拟环境 + 依赖（uv 建的虚拟环境没有 pip，用 uv pip 安装）
if [[ ! -x "$VENV/bin/python" ]]; then
  say "创建虚拟环境 $VENV"
  if command -v uv >/dev/null 2>&1 && [[ -n "${USE_UV:-}" ]]; then
    uv venv --python "$PY" "$VENV"
  else
    "$PY" -m venv "$VENV"
  fi
fi
if "$VENV/bin/python" -m pip --version >/dev/null 2>&1; then
  "$VENV/bin/python" -m pip install --quiet --upgrade pip
  "$VENV/bin/python" -m pip install --quiet -r "$SCRIPT_DIR/requirements.txt"
elif command -v uv >/dev/null 2>&1; then
  uv pip install --quiet --python "$VENV/bin/python" -r "$SCRIPT_DIR/requirements.txt"
else
  echo "虚拟环境里没有 pip，也没找到 uv：请删除 $VENV 后重跑。"; exit 1
fi
say "依赖已安装"

# 3) 配置文件（key 隐藏输入，不回显、不进 plist）
mkdir -p "$CONF_DIR"
OLD_HOST="studywam.com"; HAS_KEY=0
if [[ -f "$CONF" ]]; then
  OLD_HOST="$(sed -n 's/^LISTEN_HOST=//p' "$CONF" | tail -n1)"; OLD_HOST="${OLD_HOST:-studywam.com}"
  grep -q '^LISTEN_KEY=.\+' "$CONF" && HAS_KEY=1
fi
read -r -p "服务器域名 [$OLD_HOST]：" HOST
HOST="${HOST:-$OLD_HOST}"
HOST="${HOST#http://}"; HOST="${HOST#https://}"; HOST="${HOST%/}"
if [[ $HAS_KEY == 1 ]]; then
  PROMPT="通讯密钥 LISTEN_PAYMENT_KEY（输入时不显示；直接回车 = 保留原来的）："
else
  PROMPT="通讯密钥 LISTEN_PAYMENT_KEY（输入时不显示）："
fi
read -r -s -p "$PROMPT" KEY; echo
if [[ -z "$KEY" ]]; then
  if [[ $HAS_KEY == 1 ]]; then
    KEY="$(sed -n 's/^LISTEN_KEY=//p' "$CONF" | tail -n1)"
  else
    echo "没有输入密钥，已退出。"; exit 1
  fi
fi
umask 077
TMP_CONF="$(mktemp "$CONF_DIR/.studywam-listen.XXXXXX")"
{
  echo "# StudyWAM Mac 微信监听配置（只给自己看，不要提交/截图/发聊天）"
  echo "LISTEN_HOST=$HOST"
  echo "LISTEN_SCHEME=https"
  printf 'LISTEN_KEY=%s\n' "$KEY"
} > "$TMP_CONF"
chmod 600 "$TMP_CONF"
mv "$TMP_CONF" "$CONF"
unset KEY
say "配置已写入 $CONF（权限 600）"

# 4) 生成并加载 LaunchAgent
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
VPY="$VENV/bin/python"
sed -e "s#__VENV_PYTHON__#$VPY#g" -e "s#__SCRIPT__#$SCRIPT#g" -e "s#__HOME__#$HOME#g" \
  "$SCRIPT_DIR/com.studywam.payment-listen.plist" > "$PLIST"
plutil -lint "$PLIST" >/dev/null
launchctl bootout "$GUI/$LABEL" 2>/dev/null || true
launchctl bootstrap "$GUI" "$PLIST"
launchctl enable "$GUI/$LABEL" || true
say "已加载开机自启：$PLIST"

REAL_PY="$("$VPY" -c 'import sys,os;print(os.path.realpath(sys.executable))')"
cat <<TIP

下一步（很重要）：
  1. 授权「屏幕录制」：系统设置 › 隐私与安全性 › 屏幕与系统录音（旧版叫「屏幕录制」），
     点「+」添加下面这个真实的 Python 程序并打开开关（按 Cmd+Shift+G 粘贴路径）：
       $REAL_PY
     授权后重启服务：launchctl kickstart -k $GUI/$LABEL
  2. 微信保持登录，停在「微信收款助手」对话，窗口不要最小化；Mac 插电，屏幕不要锁定。
  3. 自检（在终端里运行时权限算在「终端」头上，终端也要打开屏幕录制）：
       $VPY "$SCRIPT" --diagnose
  4. 看后台运行日志：tail -f ~/Library/Logs/studywam-payment-listen.log
     （日志里出现「心跳失败」以外的「!!!」就是需要处理的问题）
TIP
