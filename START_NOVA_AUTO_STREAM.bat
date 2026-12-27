@echo off
title NOVA PLAY AUTO-STREAM (Zero-DB Test Server)
cd /d "%~dp0"
start "" "http://localhost:8095"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8095
