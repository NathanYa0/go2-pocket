#!/bin/zsh
cd -- "${0:A:h}" || exit 1
echo "1 = Test preview (no robot movement)"
echo "2 = Run on the real dog (clear the space; keep the remote ready)"
read "choice?Choose 1 or 2: "
if [[ "$choice" == "1" ]]; then
  python3 run-workshop.py
elif [[ "$choice" == "2" ]]; then
  python_bin="../../MuJoCo-Go2/.venv/bin/python"
  if [[ -x "$python_bin" ]]; then
    "$python_bin" run-workshop.py --run
  else
    echo "Cannot find the local Go2 Python environment. Use your Go2 Lab Python to run run-workshop.py --run."
  fi
else
  echo "Cancelled. Nothing ran."
fi
read "reply?Press Return to close."
