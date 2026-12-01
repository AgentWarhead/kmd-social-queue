# One-time job (Brett, 2026-11-30): Facebook only schedules 30 days ahead, so the Dec 30 and Dec 31 GSUW posts are
# scheduled on Dec 3 by Windows Task Scheduler. Writes its output to logs/gsuw-dec-late-fb.log.
import os, subprocess, sys
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
os.makedirs(os.path.join(root, "logs"), exist_ok=True)
with open(os.path.join(root, "logs", "gsuw-dec-late-fb.log"), "a", encoding="utf-8") as log:
    r = subprocess.run([sys.executable.replace("pythonw.exe", "python.exe"), "-X", "utf8", "tools/schedule_facebook.py",
                        "gsuw-fb-plan-dec-30-31.json", "--account", "gsuw", "--go"], cwd=root, capture_output=True, text=True,
                       creationflags=0x08000000)
    log.write(r.stdout + r.stderr + "\nexit %d\n" % r.returncode)
