// Keeps call notes to Cole's own voice: a noise-suppressed mic track for speech recognition,
// plus a loudness gate (a headset voice is much louder than people talking in the background).
let stream = null, ctx = null, an = null, buf = null, timer = null, levels = []
const gate = { kept: 0, dropped: 0, off: false }

export async function micTrack() {
  if (stream && stream.active) return stream.getAudioTracks()[0]
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { noiseSuppression: true, echoCancellation: true, autoGainControl: false, channelCount: 1 } })
    ctx = new AudioContext()
    an = ctx.createAnalyser(); an.fftSize = 1024; buf = new Float32Array(an.fftSize)
    ctx.createMediaStreamSource(stream).connect(an)
    levels = []; Object.assign(gate, { kept: 0, dropped: 0, off: false })
    clearInterval(timer)
    timer = setInterval(() => {
      an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v
      const now = Date.now(); levels.push({ t: now, v: Math.sqrt(s / buf.length) })
      while (levels.length && levels[0].t < now - 20000) levels.shift()
    }, 100)
    return stream.getAudioTracks()[0]
  } catch { return null }
}
export function releaseMic() {
  clearInterval(timer); timer = null
  stream?.getTracks().forEach(t => t.stop()); stream = null
  try { ctx?.close() } catch { } ctx = null; levels = []
}
// Newer Chrome can listen to a specific (noise-suppressed) track; older Chrome ignores it and uses the default mic
// Speech recognition uses Chrome's normal mic path (handing it a custom track broke recognition on some Chrome builds);
// the noise-suppressed track is only used to measure how loud Cole's own voice is.
export function startRec(rec) { try { rec.start() } catch { } }

// Was Cole's own (close, loud) voice on the mic in the last few seconds?
export function voiceRecent(ms = 4000) {
  if (gate.off || levels.length < 20) return true
  const vals = levels.map(l => l.v).sort((a, b) => a - b)
  const floor = vals[Math.floor(vals.length * 0.2)] || 0
  const recent = levels.filter(l => l.t > Date.now() - ms).map(l => l.v)
  const peak = recent.length ? Math.max(...recent) : 0
  return peak > Math.max(floor * 2.5, 0.01)
}
// Decide whether a finished phrase is worth keeping
export function keepResult(result, last) {
  const alt = result[0], t = (alt.transcript || '').trim()
  if (!t || t.split(/\s+/).length < 3) return false // "yeah", "uh huh", stray words
  if (alt.confidence > 0 && alt.confidence < 0.55) return false // mumbled / far-away speech
  if (last && last.toLowerCase() === t.toLowerCase()) return false
  if (!voiceRecent()) { gate.dropped++; if (!gate.kept && gate.dropped >= 6) gate.off = true; return gate.off }
  gate.kept++
  return true
}
