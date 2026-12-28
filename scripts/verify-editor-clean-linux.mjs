// Feed each stage separately. No registry, package install, host mount or network.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { pipeline } from "node:stream/promises";

// The bare OS run takes its Node and browser runtime from the same reviewed
// image. Use the original base layer's libc and loader, never a foreign pair.
const browserFiles = `
  cd /
  test -x "$BROWSER"
  libs=$(ldd "$BROWSER" | awk '$2=="=>" && $3~/^\\// && $1 !~ /^(libc|libm|libdl|libpthread|librt)\\.so/ {print substr($3,2)}')
  libdir=$(dirname "$(echo "$libs" | head -1)")
  test -n "$libs"
  tar -chf - "$(dirname "$BROWSER" | cut -c2-)" $libs "$libdir"/libsoftokn3.* "$libdir"/libfreebl* \
    "$libdir"/libnssckbi.so usr/share/fonts/truetype/liberation
`;
const sendTools = `
  send() {
    tar -C /usr/local/bin -cf /tmp/tools.tar "$@"
    stat -c %s /tmp/tools.tar
    cat /tmp/tools.tar
  }
  if [ -n "$BROWSER" ]; then send node; fi
  send ffmpeg ffprobe
`;
const installBrowser = `
  mkdir /tmp/runtime
  tar -C /tmp/runtime -ixf -
  printf '<fontconfig><dir>/tmp/runtime/usr/share/fonts/truetype/liberation</dir><cachedir>/tmp/fontcache</cachedir></fontconfig>' > /tmp/fonts.conf
  export FONTCONFIG_FILE=/tmp/fonts.conf
  export LD_LIBRARY_PATH=$(dirname "$(find /tmp/runtime/lib -name libnss3.so | head -1)")
  export KAVIO_CHROMIUM_PATH="/tmp/runtime$BROWSER"
  node clean.mjs browser </dev/null
`;

export async function cleanLinux(input, base, donor, browser = "") {
  for (const id of [base, donor])
    assert.match(id ?? "", /^sha256:[0-9a-f]{64}$/, "Supply immutable local base and media image IDs");
  assert.notEqual(base, donor);
  const inspect = id => JSON.parse(execFileSync("docker", ["image","inspect",id], {encoding:"utf8"}))[0];
  const os = inspect(base), tools = inspect(donor);
  assert.equal(os.Architecture, tools.Architecture, "Media tools must match the clean guest architecture");
  if (browser) {
    assert.match(browser, /^\/ms-playwright\/chromium_headless_shell-\d+\/chrome-linux\/headless_shell$/);
    assert.deepEqual(os.RootFS.Layers,[tools.RootFS.Layers[0]],"Use the unmodified first OS layer of the reviewed image");
  }
  const common = ["run","--rm","--pull=never","--network","none","--read-only","--cap-drop=ALL",
    "--security-opt=no-new-privileges","--user","1000:1000","--env","BROWSER="+browser];
  const guest = spawn("docker", [...common, "-i", "--tmpfs","/tmp:rw,exec,size=1g,mode=1777",
    "--env","HOME=/tmp","--env","NODE_PATH=","--entrypoint","/bin/sh",base,"-ec",`
      mkdir /tmp/consumer /tmp/media
      cd /tmp/consumer
      head -c ${input.length} | tar -xf -
      receive() {
        read -r size
        test "$size" -gt 0 && test "$size" -lt 400000000 || exit 1
        head -c "$size" | tar -C /tmp/media -xf -
      }
      export PATH="/tmp/media:$PATH"
      if [ -n "$BROWSER" ]; then
        ! command -v node || exit 1
        receive
      fi
      node clean.mjs before </dev/null
      receive
      node clean.mjs after </dev/null
      ${browser ? installBrowser : ""}
    `], {stdio:["pipe","pipe","inherit"], timeout:120000});
  const media = spawn("docker", [...common,"--tmpfs","/tmp:rw,noexec,size=300m,mode=1777",
    "--entrypoint","/bin/sh",donor,"-ec",sendTools + (browser ? browserFiles : "")],
    {stdio:["ignore","pipe","inherit"],timeout:120000});
  let output = "";
  guest.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const [guestExit, mediaExit] = await Promise.all([once(guest,"close"),once(media,"close"),
    pipeline((async function* () { yield input; yield* media.stdout; })(), guest.stdin)]);
  assert.equal(guestExit[0],0,"Clean Linux consumer failed");
  assert.equal(mediaExit[0],0,"Local media transfer failed");
  const lines = output.trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(lines.map(row => row.stage),browser ? ["before","after","browser"] : ["before","after"]);
  return {base, donor, ...(browser && {baseLayer:os.RootFS.Layers[0],browser:lines[2]}), before:lines[0], after:lines[1]};
}
