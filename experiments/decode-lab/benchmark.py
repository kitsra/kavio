"""Measure local H.264 decode to BGRA and hardware decode through one Metal pass."""
import json
import os
from pathlib import Path
import statistics
import subprocess as sp
import tempfile
import time

root = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory() as work:
    binary = Path(work)/"vt-metal"
    source = Path(work)/"input.mp4"
    sp.run(["sh",root/"build.sh"],env={**os.environ,"KAVIO_DECODE_LAB_BIN":str(binary)},check=True)
    sp.run(["ffmpeg","-v","error","-f","lavfi","-i","testsrc2=s=1280x720:r=30",
            "-frames:v","120","-c:v","libx264","-bf","0","-preset","veryfast",
            "-pix_fmt","yuv420p",source],check=True)
    cmds = [
        ["ffmpeg","-v","error","-i",source,"-pix_fmt","bgra","-f","rawvideo","-"],
        [binary,"--input",source,"--width","1280","--height","720","--fps","30"],
    ]
    cmds.append([*cmds[1],"--async"])
    samples = [[],[],[]]
    for i in range(-1,6):
        for j in [i%3,(i+1)%3,(i+2)%3]:
            start = time.perf_counter()
            result = sp.run(cmds[j],check=True,stdout=sp.DEVNULL,stderr=sp.PIPE,timeout=30)
            elapsed = time.perf_counter()-start
            if j:
                info = json.loads(result.stderr.splitlines()[-1])
                assert info["depth"] == (4 if j==2 else 1)
                assert info["frames"]==info["iosurfaces"]==120 and info["hardware"]
                assert info["gpu_readbacks"]==info["cpu_pixel_locks"]==0
            if i>=0:
                samples[j].append(round(elapsed*1000,2))
    for label, series in zip(["FFmpeg CPU BGRA","VT to Metal","async VT to Metal"],samples):
        print(label,"milliseconds",series,"median",statistics.median(series))
