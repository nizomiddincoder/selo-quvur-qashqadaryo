@echo off
rem Selo (quvur) - lokal ishga tushirish: o'rnatilgan PostgreSQL + migratsiya + server (http://localhost:3100)
chcp 65001 >nul
title Selo CRM - server (oynani yopmang)
pushd "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [XATO] Node.js topilmadi. https://nodejs.org dan o'rnating va qayta urinib ko'ring.
  pause
  exit /b 1
)

rem Server allaqachon ishlayaptimi? Unda faqat brauzerni ochamiz.
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }"
if not errorlevel 1 (
  echo Server allaqachon ishlayapti. Brauzer ochilmoqda...
  start "" http://localhost:3100
  timeout /t 3 >nul
  exit /b 0
)

if not exist "node_modules" (
  echo Kutubxonalar o'rnatilmoqda ^(birinchi marta, bir necha daqiqa^)...
  call npm install
  if errorlevel 1 (
    echo [XATO] npm install muvaffaqiyatsiz tugadi.
    pause
    exit /b 1
  )
)

rem Server tayyor bo'lgach brauzerni avtomatik ochish (orqa fonda, 3 daqiqagacha kutadi)
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "for($i=0;$i -lt 90;$i++){ if (Get-NetTCPConnection -LocalPort 3100 -State Listen -ErrorAction SilentlyContinue) { Start-Process 'http://localhost:3100'; break }; Start-Sleep 2 }"

echo.
echo ==========================================================
echo   Selo CRM ishga tushmoqda...  http://localhost:3100
echo   To'xtatish uchun: Ctrl+C bosing (yoki oynani yoping)
echo ==========================================================
echo.

call npm run dev:local

echo.
echo Server to'xtadi.
popd
pause
