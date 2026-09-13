@echo off
rem 局域网静态服务器（壁纸 + HDR 测试页）：双击启动，关闭此窗口即停止
cd /d "%~dp0.."
echo ================================================
echo   壁纸:       http://localhost:8123/
echo   HDR 测试页: http://localhost:8123/hdr-test/
echo   局域网地址见启动输出（关闭窗口 = 停止服务）
echo ================================================
node scripts/serve-lan.mjs
pause
