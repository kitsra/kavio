"""macOS lab. Requires an isolated build directory and system FFmpeg/ffprobe."""
import json
import math
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess as sp
import sys
import tempfile
import time

BUILD = Path(sys.argv[1]).resolve()
FF = os.environ.get("KAVIO_FFMPEG_PATH") or shutil.which("ffmpeg")
CPU = [BUILD / "kavio-native", "--scene", "scene.json", "--ffmpeg", FF]
GPU = [BUILD / "metal-lab", "scene.json"]


def fixture(w, h, frames, static=False):
    layers = []
    for i, color in enumerate([[29, 90, 173, 235], [235, 87, 62, 182], [240, 185, 73, 255]]):
        start = 2 if i == 2 and not static else 0
        states = [dict(frame=f, x=w*(.46+.085*math.sin(f/15+i)),
                       y=h*(.4+i*.12), scale=.96, rotation=4+i*7+f*.08, opacity=.82)
                  for f in range(start, 1 if static else frames)]
        layers.append(dict(id=str(i), width=int(w*(1-i*.22)), height=int(h*(1-i*.25)),
                           anchor=[.5, .5], start=start, end=frames, states=states,
                           content=dict(kind="rect", color=color)))
    layers.append(dict(id="title", width=int(w*.8), height=int(h*.25), anchor=[.5,.5],
                       start=0, end=frames, states=[dict(frame=0,x=w/2,y=h/2,scale=1,
                       rotation=0,opacity=1)],content=dict(kind="text",text="Kavio Metal",
                       family="Inter",style="Regular",size=h*.1,color=[255]*4,
                       align="center",letter_spacing=0)))
    return dict(protocol=2,width=w,height=h,frames=frames,background=[16,32,48,255],layers=layers)


def run(args, **kw):
    return sp.run(args, check=True, stderr=sp.PIPE, timeout=120, **kw)


def check():
    scene = fixture(320,180,12)
    scene["layers"][0]["states"][1]["scale"] = 0
    scene["layers"][-1]["states"].append(dict(frame=5,x=168.25,y=90,scale=.93,rotation=12,opacity=.7))
    run([FF, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=128x72",
         "-frames:v", "1", "-update", "1", "fixture.png"])
    scene["layers"].insert(1, dict(id="image", width=128, height=72, anchor=[.5,.5],
        start=0, end=9, content=dict(kind="image",path=str(Path("fixture.png").resolve()),fit="fill"),
        states=[dict(frame=0,x=87.5,y=42.25,scale=1.2,rotation=-15,opacity=.72)]))
    Path("scene.json").write_text(json.dumps(scene))
    ref = run(CPU, stdout=sp.PIPE).stdout
    bgra = run(GPU+["raw","-"], stdout=sp.PIPE).stdout
    rgb = bytearray(len(ref))
    for channel in range(3):
        rgb[channel::3] = bgra[2-channel::4]
    assert len(bgra)==320*180*12*4 and len(ref)==320*180*12*3
    assert bgra[3::4] == b"\xff"*(320*180*12)
    diff = [abs(a-b) for a,b in zip(ref,rgb)]
    print("Raw RGB max error",max(diff),"mean",sum(diff)/len(diff),flush=True)
    assert max(diff)<=1 and sum(diff)/len(diff)<.01
    for mode in ["copy","shared"]:
        run(GPU+[mode,mode+".mp4"])
        verify(mode+".mp4",scene)
    scene["layers"][0]["content"] = dict(kind="video",path=str(Path("shared.mp4").resolve()),fit="cover",fps=30,
                                             offset_frames=0,playback_rate=1)
    Path("scene.json").write_text(json.dumps(scene))
    result=sp.run(GPU+["shared","bad.mp4"],capture_output=True,timeout=10)
    assert result.returncode and b"static surfaces" in result.stderr and not Path("bad.mp4").exists()


def verify(path, scene):
    stream=json.loads(run(["ffprobe","-v","error","-count_frames","-select_streams","v:0",
        "-show_entries","stream=codec_name,width,height,nb_read_frames,avg_frame_rate",
        "-of","json",path],stdout=sp.PIPE).stdout)["streams"][0]
    assert stream==dict(codec_name="h264",width=scene["width"],height=scene["height"],
                        nb_read_frames=str(scene["frames"]),avg_frame_rate="30/1"),stream


def measure(scene, mode):
    start=time.perf_counter()
    path=mode+".mp4"
    if mode=="cpu":
        run(CPU,stdout=sp.DEVNULL)
    elif mode=="pipe":
        with sp.Popen(CPU,stdout=sp.PIPE,stderr=sp.PIPE) as producer:
            try:
                run([FF,"-v","error","-y","-f","rawvideo","-pix_fmt","rgb24","-s",
                     f'{scene["width"]}x{scene["height"]}',"-framerate","30","-i","-",
                     "-an","-c:v","h264_videotoolbox","-allow_sw","0","-b:v","8M",
                     "-bf","0","-pix_fmt","yuv420p",path],stdin=producer.stdout)
            finally:
                producer.stdout.close()
            assert producer.wait(timeout=10)==0,producer.stderr.read()
    else:
        Path(path).unlink(missing_ok=True)
        result=run(GPU+[mode,path],stdout=sp.DEVNULL)
        stats=json.loads(result.stderr.splitlines()[-1])
        assert stats["frameCopies"]==(scene["frames"] if mode=="copy" else 0)
    return round(time.perf_counter()-start,5)


def bench():
    results={}
    for name,w,h,n in [("1080p",1920,1080,120),("4k",3840,2160,36),("static",1920,1080,120)]:
        scene=fixture(w,h,n,name=="static")
        Path("scene.json").write_text(json.dumps(scene))
        modes=["cpu","draw","pipe","copy","shared"]
        samples={m:[] for m in modes}
        for i in range(-1,5):
            for m in modes[i:]+modes[:i]:
                t=measure(scene,m)
                if i>=0:
                    samples[m].append(t)
        for m in ["pipe","copy","shared"]:
            verify(m+".mp4",scene)
        scores={}
        for m in ["pipe","copy"]:
            log=run([FF,"-hide_banner","-i",m+".mp4","-i","shared.mp4","-lavfi","ssim",
                     "-f","null","-"]).stderr.decode()
            scores[m]=float(re.search(r"All:([.0-9]+)",log)[1])
            assert scores[m]>.97,scores
        results[name]=dict(seconds=samples,ssimAgainstShared=scores)
        print(name,{m:statistics.median(s) for m,s in samples.items()},scores,flush=True)
        (BUILD/"results.json").write_text(json.dumps(results,indent=2)+"\n")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as work:
        os.chdir(work)
        try:
            check()
            if "--check" not in sys.argv:
                bench()
        except sp.CalledProcessError as e:
            print(e.stderr.decode(),file=sys.stderr)
            raise
