@echo off
rem Starts the Block Stacker Helper window (no console). Uses the tool's own .venv (see requirements.txt).
if not exist "%~dp0.venv\Scripts\pythonw.exe" (
    echo No .venv yet. In this folder run:  python -m venv .venv ^&^& .venv\Scripts\python -m pip install -r requirements.txt
    pause
    exit /b 1
)
start "" "%~dp0.venv\Scripts\pythonw.exe" "%~dp0gui.py"
