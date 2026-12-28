// The portable container has FFmpeg and Chromium only. Keep the native
// subtests visible in its report and require native by default everywhere.
export function backendTest(t,mode,title,run) {
  const portable = process.platform==="linux" && process.env.KAVIO_MIGRATION_PORTABLE==="1";
  const skip = portable && mode.renderMode==="native" ? "Linux portable image has no native binary" : false;
  return t.test(title,{skip},run);
}
