#!/usr/bin/env bash
# 在无 root 的 Debian 12 容器中为 Playwright 下载的 Chromium 补齐缺失共享库。
# 做法：apt-get download 所需 deb 到 /tmp/chromedeps 并解压到 /tmp/chromeroot，
# 运行浏览器时通过 LD_LIBRARY_PATH 指向 /tmp/chromeroot/usr/lib/x86_64-linux-gnu。
# 本脚本仅用于本机/CI 冒烟；Docker 交付镜像使用 nginx 静态服务，不需要浏览器。
set -euo pipefail

LIST_DIR=/tmp/apt/lists
DEB_DIR=/tmp/chromedeps/debs
ROOT=/tmp/chromeroot
mkdir -p "$LIST_DIR/partial" "$DEB_DIR" "$ROOT"

apt-get -o Dir::State::Lists="$LIST_DIR" -o Dir::Cache=/tmp/apt/cache update >/dev/null

PKGS="libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libatk1.0-0 libatk-bridge2.0-0 \
libatspi2.0-0 libdrm2 libgbm1 libxkbcommon0 libwayland-server0 libxi6 libxrender1 libxext6 \
libx11-6 libxcb1 libxcb-shm0 libxcb-render0 libxcb-randr0 libxcb-xfixes0 libxcb-shape0 \
libxinerama1 libxcursor1 libxss1 libfontconfig1 libfreetype6 libdbus-1-3 libexpat1 \
libglib2.0-0 libpng16-16 libuuid1 libxcb-dri3-0 libxcb-present0 libxcb-sync1 \
libxshmfence1 libxcb-glx0 libxcb-dri2-0 libegl1 libgl1 libglx0 libopengl0"

cd "$DEB_DIR"
# shellcheck disable=SC2086
apt-get -o Dir::State::Lists="$LIST_DIR" download $PKGS || true
for d in *.deb; do dpkg-deb -x "$d" "$ROOT"; done

echo "依赖已解压到 $ROOT"
echo "运行冒烟： LD_LIBRARY_PATH=$ROOT/usr/lib/x86_64-linux-gnu npm run smoke"
