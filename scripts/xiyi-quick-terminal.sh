#!/usr/bin/env bash
set -eu

# Temporary browser terminal for the Xiyi experiment container.
# It uses Cloudflare Quick Tunnel and does not expose SSH or Docker ports.
# Stop with Ctrl-C; the URL is temporary and changes on the next start.

if [ "$(id -u)" -ne 0 ]; then
  echo '请以 root 运行此脚本' >&2
  exit 1
fi

case "$(uname -m)" in
  x86_64|amd64) CF_ASSET='cloudflared-linux-amd64'; TTYD_ASSET='ttyd.x86_64' ;;
  aarch64|arm64) CF_ASSET='cloudflared-linux-arm64'; TTYD_ASSET='ttyd.aarch64' ;;
  *) echo "不支持的架构: $(uname -m)" >&2; exit 1 ;;
esac

command -v curl >/dev/null 2>&1 || { echo '缺少 curl，请先安装 curl' >&2; exit 1; }

install -m 0755 /dev/null /usr/local/bin/cloudflared
curl -fL --retry 3 "https://github.com/cloudflare/cloudflared/releases/latest/download/${CF_ASSET}" \
  -o /usr/local/bin/cloudflared

install -m 0755 /dev/null /usr/local/bin/ttyd
curl -fL --retry 3 "https://github.com/tsl0922/ttyd/releases/latest/download/${TTYD_ASSET}" \
  -o /usr/local/bin/ttyd

PASS="$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20)"
cleanup() {
  kill "${TTYD_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# Bind ttyd to loopback. The random Basic Auth password protects the public URL.
ttyd --writable --port 7681 --credential "xiyi:${PASS}" bash >/tmp/xiyi-ttyd.log 2>&1 &
TTYD_PID=$!

echo "终端用户名: xiyi"
echo "终端密码: ${PASS}"
echo '等待 Cloudflare 临时地址，看到 trycloudflare.com 后用浏览器打开。'
exec /usr/local/bin/cloudflared tunnel --no-autoupdate --protocol http2 \
  --url http://127.0.0.1:7681
