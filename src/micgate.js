// Keeps call notes to Cole's own voice.
// Speech recognition can't pick one voice, so every finished phrase is checked against the mic loudness *while that
// phrase was being spoken*: a headset voice is far louder than people in the room or the other caller leaking from speakers.
// A quick voice check (Cole reads one sentence) sets how loud "Cole" is; without it the level is learned on the fly.
let stream = null, ctx = null, an = null, buf = null, timer = null, levels = []
const gate = { kept: 0, dropped: 0, off: false }
const phrases = new Map()
const VOICE_KEY = 'voiceLevel'
export const voiceLevel = () => { const v = parseFloat(localStorage.getItem(VOICE_KEY) || ''); return v > 0 ? v : null }

export async function micTrack() {
  if (stream && stream.active) return stream.getAudioTracks()[0]
  try {
    // Meter only — echo cancellation off so the level reflects what the recognizer's mic actually hears
    stream = await navigator.mediaDevices.getUserMedia({ audio: { noiseSuppression: false, echoCancellation: false, autoGainControl: false, channelCount: 1 } })
    ctx = new AudioContext()
    an = ctx.createAnalyser(); an.fftSize = 1024; buf = new Float32Array(an.fftSize)
    ctx.createMediaStreamSource(stream).connect(an)
    levels = []; Object.assign(gate, { kept: 0, dropped: 0, off: false })
    clearInterval(timer)
    timer = setInterval(() => {
      an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v
      const now = Date.now(); levels.push({ t: now, v: Math.sqrt(s / buf.length) })
      while (levels.length && levels[0].t < now - 60000) levels.shift()
    }, 50)
    return stream.getAudioTracks()[0]
  } catch { return null }
}
// Name of the mic Chrome is using for this site (speech recognition uses the same one)
export async function micName() {
  const had = !!(stream && stream.active)
  const t = await micTrack(); const name = t?.label || ''
  if (!had) releaseMic()
  return name
}
export function releaseMic() {
  clearInterval(timer); timer = null
  stream?.getTracks().forEach(t => t.stop()); stream = null
  try { ctx?.close() } catch { } ctx = null; levels = []
}
export function startRec(rec) { phrases.clear(); try { rec.start() } catch { } }

// Loudness that counts as Cole talking
function threshold() {
  const mine = voiceLevel()
  const vals = levels.map(l => l.v).sort((a, b) => a - b)
  const floor = vals[Math.floor(vals.length * 0.2)] || 0
  if (mine) return Math.max(mine * 0.45, floor * 3)
  const p95 = vals[Math.floor(vals.length * 0.95)] || 0 // no voice check yet: Cole is the loudest thing on a headset
  return Math.max(floor * 3, p95 * 0.4, 0.01)
}
// Remember when each phrase started (first time the recognizer reports it)
export function markPhrase(i) { if (!phrases.has(i)) phrases.set(i, Date.now()) }
export function voiceRecent(ms = 1500) {
  if (gate.off || levels.length < 20) return true
  const thr = threshold(), from = Date.now() - ms
  return levels.some(l => l.t >= from && l.v > thr)
}
// Keep a finished phrase only if Cole's voice was on the mic for a good part of it
export function keepResult(result, last, i) {
  const alt = result[0], t = (alt.transcript || '').trim()
  const startedAt = (phrases.get(i) || Date.now() - 2500) - 700; phrases.delete(i)
  if (!t || t.split(/\s+/).length < 3) return false // "yeah", "uh huh", stray words
  if (alt.confidence > 0 && alt.confidence < 0.6) return false // mumbled / far-away speech
  if (last && last.toLowerCase() === t.toLowerCase()) return false
  if (gate.off || levels.length < 20) return true
  const thr = threshold(), win = levels.filter(l => l.t >= startedAt)
  const loud = win.filter(l => l.v > thr).length
  const ok = win.length >= 4 && loud >= 4 && loud / win.length >= 0.18
  if (!ok) { gate.dropped++; if (!gate.kept && gate.dropped >= 8 && !voiceLevel()) gate.off = true; return false }
  gate.kept++
  return true
}
// Voice check: record ~5s of Cole reading a sentence; his level = median of the louder half
export async function voiceCheck(ms = 5000) {
  const had = !!(stream && stream.active)
  if (!(await micTrack())) return null
  const from = Date.now(); await new Promise(r => setTimeout(r, ms))
  const vals = levels.filter(l => l.t >= from).map(l => l.v).sort((a, b) => a - b)
  if (!had) releaseMic()
  const top = vals.slice(Math.floor(vals.length / 2)); const lvl = top[Math.floor(top.length / 2)] || 0
  if (lvl < 0.004) return 0
  localStorage.setItem(VOICE_KEY, String(lvl)); return lvl
}
