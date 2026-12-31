@echo off
setlocal EnableDelayedExpansion
for %%R in ("%~dp0..") do set "ROOT=%%~fR"
if /i "%~1"=="--all" (
  cd /d "%ROOT%"
  call npm test
  if errorlevel 1 exit /b !errorlevel!
  call node scripts/build-test-app.js
  if errorlevel 1 exit /b !errorlevel!
  call npx playwright test --config playwright.real-input.config.js
  exit /b !errorlevel!
)
set "ARGS="
set "FIRST="
set "RUST="
if /i "%~1"=="rust" set "RUST=1"
if defined RUST (
  for %%A in (%*) do (
    if defined FIRST (set ARGS=!ARGS! "%%~A") else set "FIRST=rust"
  )
) else (
  for %%A in (%*) do (
    set "ARG=%%~A"
    if not "!ARG:~0,1!"=="-" (
      set "ARG=%%~fA"
      set "ARG=!ARG:%ROOT%\=!"
      set "ARG=!ARG:\=/!"
    )
    if not defined FIRST set "FIRST=!ARG!"
    set ARGS=!ARGS! "!ARG!"
  )
)
cd /d "%ROOT%"
if defined RUST (
  call npm run test:rust -- !ARGS!
) else if not defined FIRST (
  call npm test
) else (
  echo !FIRST!| findstr /i /r "\.test\.js$" >nul
  if errorlevel 1 (
    call npm run test:integration -- !ARGS!
  ) else (
    call node --test !ARGS!
  )
)
exit /b !errorlevel!
