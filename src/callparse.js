// Turns what Cole said on a call (his side only) into an outcome, tags, a short note and a next-call date.
// Pure functions — no DOM, no database — so they can be tested on their own.

export const OUTCOMES = ['No answer', 'Left voicemail', 'Spoke', 'Meeting set', 'Not interested', 'Wrong number']

// Tag groups shown in the app. Order matters: it's the order chips appear in.
export const TAG_GROUPS = [
  ['How it went', ['Warm', 'Neutral', 'Cold']],
  ['What they’re thinking', ['Thinking of selling', 'Holding', 'Wants analysis', 'Refinancing', '1031', 'Buyer', 'Needs leasing help', 'Not interested']],
  ['Timing', ['Timing · now', 'Timing · 6–12 months', 'Timing · next year', 'Timing · 2+ years', 'Timing · after tax/lease event']],
]
export const ALL_TAGS = TAG_GROUPS.flatMap(g => g[1])

const has = (t, ...res) => res.some(r => r.test(t))

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
const NUMS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, a: 1, an: 1, couple: 2, few: 3 }
const ORD = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19, twentieth: 20, 'twenty first': 21, 'twenty second': 22, 'twenty third': 23, 'twenty fourth': 24, 'twenty fifth': 25, 'twenty sixth': 26, 'twenty seventh': 27, 'twenty eighth': 28, 'twenty ninth': 29, thirtieth: 30, 'thirty first': 31 }

const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
const addMonths = (d, n) => { const x = new Date(d); x.setMonth(x.getMonth() + n); return x }
// Weekends roll forward to Monday
const weekday = d => { const x = new Date(d); while (x.getDay() === 0 || x.getDay() === 6) x.setDate(x.getDate() + 1); return x }
export function addBusinessDays(from, n) { const x = new Date(from); let k = 0; while (k < n) { x.setDate(x.getDate() + 1); if (x.getDay() !== 0 && x.getDay() !== 6) k++ } return x }

function nextDow(from, dow, { nextWeek = false } = {}) {
  const x = new Date(from); let diff = (dow - x.getDay() + 7) % 7
  if (diff === 0) diff = 7
  if (nextWeek && diff < 7 && x.getDay() !== 0 && dow > x.getDay()) diff += 7
  return addDays(x, diff)
}

// "two weeks", "a month", "next week", "monday", "the 21st", "january", "after the new year"
export function findDate(text, from) {
  const t = ' ' + text.toLowerCase().replace(/[^\w\s:']/g, ' ').replace(/\s+/g, ' ') + ' '
  let m
  if ((m = t.match(/ in (\d+|one|two|three|four|five|six|a|an|a couple of|a few) (day|week|month)s? /))) {
    const n = NUMS[m[1].replace('a couple of', 'couple').replace('a few', 'few')] || +m[1] || 1
    return m[2] === 'day' ? addDays(from, n) : m[2] === 'week' ? addDays(from, 7 * n) : addMonths(from, n)
  }
  if ((m = t.match(/ (\d+|one|two|three|four|five|six|a couple of|a few) (week|month)s? from now /))) {
    const n = NUMS[m[1].replace('a couple of', 'couple').replace('a few', 'few')] || +m[1] || 1
    return m[2] === 'week' ? addDays(from, 7 * n) : addMonths(from, n)
  }
  if (/ (after|first of|beginning of|start of|early) the new year /.test(t) || / after the holidays /.test(t)) return weekday(new Date(from.getFullYear() + (from.getMonth() >= 9 ? 1 : 0), 0, 6))
  if ((m = t.match(/ (?:the )?(\d{1,2})(?:st|nd|rd|th) /)) || (m = t.match(new RegExp(' the (' + Object.keys(ORD).join('|') + ') ')))) {
    const day = +m[1] || ORD[m[1]]
    if (day >= 1 && day <= 31) {
      let d = new Date(from.getFullYear(), from.getMonth(), day)
      if (d <= from) d = new Date(from.getFullYear(), from.getMonth() + 1, day)
      return d
    }
  }
  if ((m = t.match(new RegExp(' (' + MONTHS.join('|') + ')(?: (\\d{1,2}))? ')))) {
    const mo = MONTHS.indexOf(m[1]); let y = from.getFullYear(); if (mo < from.getMonth() || (mo === from.getMonth() && !m[2])) y++
    return weekday(new Date(y, mo, m[2] ? +m[2] : 5))
  }
  if (/ next week /.test(t)) return nextDow(from, 1, { nextWeek: true })
  if (/ tomorrow /.test(t)) return weekday(addDays(from, 1))
  if ((m = t.match(new RegExp(' (next )?(' + DAYS.join('|') + ') ')))) return nextDow(from, DAYS.indexOf(m[2]), { nextWeek: !!m[1] })
  return null
}

// "at 10", "10:30", "11 30", "2 pm", "noon"
export function findTime(text) {
  const t = ' ' + text.toLowerCase().replace(/\./g, '') + ' '
  if (/ noon /.test(t)) return '12:00'
  const m = t.match(/ (?:at )?(\d{1,2})(?::| )?(\d{2})? ?(am|pm|a m|p m|o'?clock)? /g)
  if (!m) return null
  for (const raw of m) {
    const x = raw.match(/(?:at )?(\d{1,2})(?::| )?(\d{2})? ?(am|pm|a m|p m|o'?clock)?/)
    let h = +x[1], min = x[2] ? +x[2] : 0
    const ap = (x[3] || '').replace(' ', '')
    const anchored = /^ at /.test(raw) || ap || x[2]
    if (!anchored || h > 12 || h === 0 || min > 59) continue
    if (ap === 'pm' && h < 12) h += 12
    else if (ap !== 'am' && h < 7) h += 12 // "at 2" on a work call means 2 PM
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
  }
  return null
}

const MEETING = [/\b(meet|meeting|coffee|lunch|breakfast|sit down|stop by|swing by|come by)\b/, /\b(teams|zoom|calendar) invite\b/, /\bsee you (on |then|monday|tuesday|wednesday|thursday|friday|at)/, /\bsend (you|over) (a|an) (teams|calendar|zoom|meeting)? ?invite\b/]
const VOICEMAIL = [/\b(leave|leaving|i'?ll leave) (you )?a (message|voicemail)\b/, /\bgive me a (call|ring) back\b/, /\bmy (cell|number|direct line) is\b/, /\b(this|it'?s) cole rogers (with|from) marcus\b.*\b(reach|call) me\b/, /\bcall me back at\b/, /\bvoicemail\b/]
const WRONG = [/\bwrong number\b/, /\bsorry (to bother|for bothering)\b.*\b(wrong|not)\b/, /\b(must|might) have the wrong\b/, /\bdon'?t (own|have) (that|the) (building|property)\b/]
// Signs Cole is responding to someone (so it wasn't a voicemail)
const LISTENING = [/\b(got it|so you|you'?re|you'?d|you said|makes sense|understood|sounds good|i hear you|absolutely|of course)\b/]
const NOT_INT = [/\bnot interested\b/, /\bno interest\b/, /\b(take|taking) you off\b/, /\bwon'?t (call|bother) you again\b/, /\bdon'?t (want|plan) to sell\b/]

const TAG_RULES = [
  ['Warm', [/\b(great|awesome|perfect|love (to|that)|appreciate (it|that|your time)|sounds good|excited|glad)\b/]],
  ['Cold', [/\b(no worries|understood|i understand|not a good time|bad time|i'?ll let you go)\b/]],
  ['Thinking of selling', [/\b(consider|considering|think(ing)? (about|of)|open to|would) (selling|a sale|listing|putting it on the market)\b/, /\bsell(ing)? (it )?(after|next|in|once|when)\b/, /\bwhen you'?re ready to sell\b/]],
  ['Holding', [/\b(hold|holding|keep|keeping) (it|onto it|the building|the property|for now|long term)\b/, /\bnot (looking to|planning to|going to) sell\b/]],
  ['Wants analysis', [/\bstrategic analysis\b/, /\b(valuation|what (it'?s|the building is|your building is) worth|comps|sale comps|broker opinion|bov)\b/, /\bput (something|that|it|one) together\b/]],
  ['Refinancing', [/\b(refi|refinanc\w*|loan (is )?(coming due|maturing|matures)|maturity)\b/]],
  ['1031', [/\b(1031|ten thirty one|exchange)\b/]],
  ['Buyer', [/\b(looking to (buy|acquire|pick up)|buy (another|more|something)|acquisition|in the market for|what are you looking for)\b/]],
  ['Needs leasing help', [/\b(lease (it )?up|leasing|vacan\w*|tenant(s)?|space available)\b/]],
  ['Timing · now', [/\b(right now|this year|asap|as soon as possible|immediately|ready now)\b/]],
  ['Timing · 6–12 months', [/\b(six months|6 months|later (this|next) year|in a year|within a year|twelve months|12 months)\b/]],
  ['Timing · next year', [/\bnext year\b/, /\b(after|first of|beginning of) the new year\b/, /\bin 2027\b/]],
  ['Timing · 2+ years', [/\b(two|2|three|3|few|couple|several) years\b/]],
  ['Timing · after tax/lease event', [/\b(tax (reasons|purposes|hit|bill)|capital gains|depreciation|lease (is )?(up|ends|expires|expiring|renew\w*))\b/]],
]

export function parseCall(segments, { from = new Date(), priority = 'C' } = {}) {
  const segs = segments.map(s => s.trim()).filter(Boolean)
  const text = segs.join('. ').toLowerCase()
  const words = text.split(/\s+/).filter(Boolean).length
  from = new Date(from); from.setHours(0, 0, 0, 0)

  let outcome = 'Spoke'
  if (!words) outcome = 'No answer'
  else if (has(text, ...WRONG)) outcome = 'Wrong number'
  else if (has(text, ...VOICEMAIL) && !has(text, ...LISTENING) && segs.length <= 3) outcome = 'Left voicemail'
  else if (has(text, ...NOT_INT)) outcome = 'Not interested'
  else if (has(text, ...MEETING) && (findDate(text, from) || findTime(text))) outcome = 'Meeting set'

  const tags = new Set()
  if (outcome === 'Spoke' || outcome === 'Meeting set' || outcome === 'Not interested') {
    for (const [tag, res] of TAG_RULES) if (has(text, ...res)) tags.add(tag)
  }
  if (outcome === 'Not interested') { tags.add('Not interested'); tags.delete('Warm'); tags.add('Cold') }
  if (outcome === 'Meeting set') { tags.delete('Cold'); tags.add('Warm') }
  if (tags.has('Warm') && tags.has('Cold')) tags.delete('Cold')
  if ((outcome === 'Spoke') && !tags.has('Warm') && !tags.has('Cold')) tags.add('Neutral')
  const timing = ALL_TAGS.filter(t => t.startsWith('Timing') && tags.has(t))
  if (timing.length > 1) timing.slice(1).forEach(t => tags.delete(t))

  // Next call / meeting date
  const said = findDate(text, from), time = findTime(text)
  let next, nextTime = null
  const cadence = { A: addDays(from, 14), B: addMonths(from, 1), C: addMonths(from, 3) }
  if (outcome === 'No answer') next = addBusinessDays(from, 1)
  else if (outcome === 'Left voicemail') next = addBusinessDays(from, 2)
  else if (outcome === 'Wrong number') next = null
  else if (outcome === 'Not interested') next = addMonths(from, 3)
  else if (outcome === 'Meeting set') { next = said || addBusinessDays(from, 2); nextTime = time }
  else next = said || cadence[priority] || cadence.C
  if (next) next = weekday(next)

  // Note: lead with the outcome so KPIs count it, then the lines that carry information
  const useful = segs.filter(s => {
    const l = s.toLowerCase()
    if (l.split(/\s+/).length < 4) return false
    if (/^(hi|hey|hello|good (morning|afternoon))\b/.test(l) && !/\b(sell|lease|analysis|meet)/.test(l)) return false
    return TAG_RULES.some(([, res]) => has(l, ...res)) || has(l, ...MEETING) || /\b(so you|got it|you'?re|you said|makes sense|understood)\b/.test(l) || findDate(l, from)
  }).slice(0, 4)
  const body = useful.map(s => s.replace(/^\w/, c => c.toUpperCase()).replace(/[.?!]*$/, '.')).join(' ')

  return { outcome, tags: [...tags], next, nextTime, body, words, summary: summarize(segs, useful, tags, outcome) }
}

// Short third-person summary of what Cole said back to the owner: "Would consider selling next year. Wants the strategic analysis emailed."
const FILLER = /^(okay|ok|so|alright|all right|yeah|yes|well|great|perfect|awesome|got it|gotcha|sounds good|makes sense|understood|right|and|um+|uh+|like)\b[\s,]*/i
const LEAD = /^(it sounds like|sounds like|what i'?m hearing is|so what you'?re saying is|you'?re saying|you said|you mentioned|i hear you|if i understand|so basically)\b[\s,]*(that\s+)?/i
const SWAPS = [[/\b(email|send|call|text|tell|give|show|get|meet|help|with|to|for|at|from|ping|reach|thank)\s+you\b/gi, '$1 them'], [/\byou'?re\b/gi, 'they’re'], [/\byou'?d\b/gi, 'they’d'], [/\byou'?ll\b/gi, 'they’ll'], [/\byou'?ve\b/gi, 'they’ve'], [/\byourself\b/gi, 'themselves'], [/\byour\b/gi, 'their'], [/\byou\b/gi, 'they'],
  [/\bthey was\b/gi, 'they were'], [/\bthey wants\b/gi, 'they want'], [/\bthey has\b/gi, 'they have'], [/\bthey is\b/gi, 'they are']]
const KEY = /\b(sell|selling|sold|buy|price|value|worth|cap|lease|tenant|vacan|loan|refi|debt|partner|wife|husband|brother|son|daughter|famil|analysis|valuation|email|send|meet|coffee|call (you|them) back|next (week|month|year)|years?|months?|million|interested|not interested|1031|exchange|tax|estate|retire|hold|keep)\b/i
function rewrite(s) {
  let t = s.trim()
  for (let i = 0; i < 3; i++) t = t.replace(FILLER, '').replace(LEAD, '')
  for (const [re, to] of SWAPS) t = t.replace(re, to)
  t = t.replace(/\s+/g, ' ').replace(/[.?!,]*$/, '')
  return t ? t.charAt(0).toUpperCase() + t.slice(1) + '.' : ''
}
function summarize(segs, useful, tags, outcome) {
  if (!segs.length) return ''
  if (outcome === 'Left voicemail' || outcome === 'No answer' || outcome === 'Wrong number') return ''
  const pool = (useful.length ? useful : segs.filter(s => KEY.test(s) && s.split(/\s+/).length >= 4)).slice(0, 6)
  const seen = new Set(), out = []
  for (const s of pool) {
    const r = rewrite(s), k = r.toLowerCase().replace(/[^a-z ]/g, '').split(' ').slice(0, 5).join(' ')
    if (r.split(/\s+/).length < 3 || seen.has(k)) continue
    seen.add(k); out.push(r.length > 160 ? r.slice(0, 157).replace(/\s+\S*$/, '') + '…' : r)
    if (out.length === 3) break
  }
  const mood = ['Warm', 'Cold', 'Neutral'].find(t => tags.has(t))
  const timing = [...tags].find(t => t.startsWith('Timing'))
  const head = [mood && mood.toLowerCase(), timing && 'timing ' + timing.split('· ')[1]].filter(Boolean).join(', ')
  return [head ? head.charAt(0).toUpperCase() + head.slice(1) + '.' : '', ...out].filter(Boolean).join(' ')
}
