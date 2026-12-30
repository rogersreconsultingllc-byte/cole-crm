import { createClient } from '@supabase/supabase-js'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import * as esri from 'esri-leaflet'
import './style.css'
import Papa from 'papaparse'
import { skyState } from './beachgl.js'
import { micTrack, releaseMic, startRec, keepResult, voiceRecent, markPhrase, voiceCheck, voiceLevel, micName } from './micgate.js'
import { parseCall, OUTCOMES, TAG_GROUPS, ALL_TAGS, addBusinessDays as addBiz } from './callparse.js'

/* ---------- Config ---------- */
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://ucjicbvlctzrauahzvgf.supabase.co'
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY || 'sb_publishable_pYaBkCJkb5RpPyFhPwkibw_8gZ7TukF'
// County parcel layers from the Southwest Florida Water Management District (public, supports area searches)
const PARCEL_SVC = 'https://www25.swfwmd.state.fl.us/arcgis12/rest/services/BaseVector/parcel_search/MapServer'
const COUNTY_LAYERS = [{ id: 15, name: 'Sarasota' }, { id: 10, name: 'Manatee' }, { id: 1, name: 'Charlotte' }, { id: 13, name: 'Pinellas' }, { id: 7, name: 'Hillsborough' }]
const CITY_COUNTY = {
  sarasota: 'Sarasota', venice: 'Sarasota', nokomis: 'Sarasota', osprey: 'Sarasota', englewood: 'Sarasota', 'north port': 'Sarasota', 'longboat key': 'Sarasota', 'siesta key': 'Sarasota',
  bradenton: 'Manatee', 'lakewood ranch': 'Manatee', palmetto: 'Manatee', ellenton: 'Manatee', parrish: 'Manatee', 'anna maria': 'Manatee', 'holmes beach': 'Manatee',
  tampa: 'Hillsborough', brandon: 'Hillsborough', riverview: 'Hillsborough', 'plant city': 'Hillsborough', lutz: 'Hillsborough',
  'st petersburg': 'Pinellas', 'st. petersburg': 'Pinellas', 'saint petersburg': 'Pinellas', clearwater: 'Pinellas', largo: 'Pinellas', dunedin: 'Pinellas', 'pinellas park': 'Pinellas', seminole: 'Pinellas', 'tarpon springs': 'Pinellas',
  'port charlotte': 'Charlotte', 'punta gorda': 'Charlotte',
}
const HOME = [27.3364, -82.5307] // Sarasota
const TYPES = ['Owner', 'Seller', 'Buyer', 'Leasing', 'Other']
const STAGES = ['Prospect', 'Contacted', 'Meeting', 'BOV', 'Listing', 'Under contract', 'Closed', 'Dead']
const PRODUCT_TYPES = ['Office', 'Medical office', 'Retail', 'Industrial', 'Flex', 'Multifamily', 'Land', 'Mixed use', 'Other']
const CADENCE = { A: { days: 14, label: 'Every 2 weeks' }, B: { months: 1, label: 'Monthly' }, C: { months: 3, label: 'Quarterly' }, M: { days: 14, label: 'On market — check the listing every 2 weeks' } }
// "M" = On Market: the owner has the property listed right now — tracked separately from A/B/C
const PRIS = ['A', 'B', 'C', 'M']
const priTxt = p => p === 'M' ? 'OM' : p
const priName = p => p === 'M' ? 'On market' : p

const sb = createClient(SUPABASE_URL, SUPABASE_KEY)

/* ---------- State ---------- */
const S = {
  session: null,
  contacts: [], convos: [], buyers: [], pins: [], props: [], phones: [], holiday: [], proposals: [],
  calling: {}, // contact id → contact_phones id picked as "who I'm calling"
  tab: localStorage.getItem('tab') || 'today',
  q: '', pri: new Set(), type: '',
  pipeMode: localStorage.getItem('pipeMode') || 'board', pipeQ: '',
  calMonth: firstOfMonth(new Date()),
  live: false,
}
const TABLE_KEY = { contacts: 'contacts', conversations: 'convos', buyers: 'buyers', pins: 'pins', properties: 'props', contact_phones: 'phones', holiday_notes: 'holiday', proposals: 'proposals' }

/* ---------- Helpers ---------- */
function el(tag, attrs, ...kids) {
  const n = document.createElement(tag)
  if (attrs) for (const k in attrs) {
    const v = attrs[k]
    if (v == null || v === false) continue
    if (k === 'class') n.className = v
    else if (k === 'text') n.textContent = v
    else if (k === 'value') n.value = v
    else if (k === 'checked') n.checked = !!v
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v)
    else n.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat(4)) { if (k == null || k === false) continue; n.append(k.nodeType ? k : document.createTextNode(k)) }
  return n
}
const pad = n => String(n).padStart(2, '0')
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parse = s => { if (!s) return null; const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return y ? new Date(y, m - 1, d) : null }
function today() { const d = new Date(); d.setHours(0, 0, 0, 0); return d }
function firstOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1) }
const fmt = (s, o = { month: 'short', day: 'numeric' }) => { const d = parse(s); return d ? d.toLocaleDateString(undefined, o) : '—' }
const LONG = { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }
const daysBetween = (a, b) => Math.round((b - a) / 864e5)
function addCadence(from, p) {
  const d = new Date(from), c = CADENCE[p] || CADENCE.C
  if (c.days) d.setDate(d.getDate() + c.days)
  else { const day = d.getDate(); d.setMonth(d.getMonth() + c.months); if (d.getDate() !== day) d.setDate(0) }
  return d
}
function addBusinessDays(from, n) {
  const d = new Date(from)
  while (n > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) n-- }
  return d
}
// Phone links open Webex by default (webextel: works on Windows, Mac, iOS and Android); switchable to the device's phone app
const callWith = () => { try { return localStorage.getItem('callWith') || 'webex' } catch { return 'webex' } }
const telHref = p => {
  const d = String(p || '').replace(/\D/g, ''); if (!d) return null
  const e164 = '+' + (d.length === 10 ? '1' + d : d)
  return (callWith() === 'webex' ? 'webextel:' : 'tel:') + e164
}
const smsHref = p => { const d = String(p || '').replace(/\D/g, ''); return d ? 'sms:+' + (d.length === 10 ? '1' + d : d) : null }
const isText = n => /^text (sent|received)/i.test(String(n || '').trim())
const mapsHref = q => q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : null
const addrOf = x => x.address_query || [x.address, x.city, 'FL'].filter(Boolean).join(', ')
const slug = s => String(s).toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'contact'
const money = n => n == null || n === '' ? '—' : '$' + Math.round(Number(n)).toLocaleString()
const moneyShort = n => { if (n == null || n === '') return ''; n = Number(n); return n >= 1e6 ? '$' + (n / 1e6).toFixed(n >= 1e7 ? 0 : 2).replace(/\.?0+$/, '') + 'M' : '$' + Math.round(n / 1e3) + 'K' }
const num = n => n == null || n === '' ? '—' : Number(n).toLocaleString()
const esc = s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
const nowIso = () => new Date().toISOString()
const fmtTime = t => { if (!t) return ''; const [h, m] = String(t).split(':').map(Number); return `${((h + 11) % 12) + 1}:${pad(m || 0)} ${h < 12 ? 'AM' : 'PM'}` }
const byWhen = (a, b) => (a.next_follow_up || '9999').localeCompare(b.next_follow_up || '9999') || (a.next_time || '99').localeCompare(b.next_time || '99') || (a.priority || 'C').localeCompare(b.priority || 'C')

function toast(msg) {
  document.querySelectorAll('.toast').forEach(n => n.remove()) // newest message replaces the last so they never stack
  const t = el('div', { class: 'toast', text: msg }); document.body.append(t)
  setTimeout(() => t.remove(), 2600)
}
const convosFor = id => S.convos.filter(v => v.contact_id === id).sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on)) || b.id - a.id)
const contactById = id => S.contacts.find(c => c.id === id)
const propById = id => S.props.find(p => String(p.id) === String(id))
const propsFor = cid => S.props.filter(p => p.contact_id === cid)
// Every number on a contact card, with whose number it is. Main number first, dead numbers last.
const PHONE_DEAD = ['Wrong number', 'Disconnected', 'Do not call']
const phonesFor = cid => S.phones.filter(p => p.contact_id === cid)
  .sort((a, b) => (b.is_primary - a.is_primary) || (PHONE_DEAD.includes(a.status) - PHONE_DEAD.includes(b.status)) || (/former/i.test(a.role || '') - /former/i.test(b.role || '')) || a.id - b.id)
// Who is being called right now on this card (defaults to the main number)
const callingFor = c => { const ps = phonesFor(c.id); return ps.find(p => p.id === S.calling[c.id]) || ps.find(p => p.is_primary) || ps[0] || null }
const isOtherPerson = (c, ph) => ph && ph.person_name && ph.person_name.trim().toLowerCase() !== String(c.name || '').trim().toLowerCase()
const propTitle = p => p.name ? `${p.name} — ${p.address}` : p.address

// DOR use codes → plain labels + product type
const DOR = {
  0: ['Vacant residential', 'Land'], 1: ['Single family', 'Other'], 3: ['Multifamily 10+ units', 'Multifamily'], 4: ['Condominium', 'Other'], 8: ['Multifamily <10 units', 'Multifamily'],
  10: ['Vacant commercial', 'Land'], 11: ['Store, 1 story', 'Retail'], 12: ['Mixed use store/office/res', 'Mixed use'], 13: ['Department store', 'Retail'], 14: ['Supermarket', 'Retail'],
  15: ['Regional shopping center', 'Retail'], 16: ['Community shopping center', 'Retail'], 17: ['Office, 1 story', 'Office'], 18: ['Office, multi-story', 'Office'],
  19: ['Professional / medical office', 'Medical office'], 20: ['Airport / marina', 'Other'], 21: ['Restaurant', 'Retail'], 22: ['Drive-in restaurant', 'Retail'], 23: ['Bank / financial', 'Retail'],
  24: ['Insurance office', 'Office'], 25: ['Repair service shop', 'Retail'], 26: ['Service station', 'Retail'], 27: ['Auto sales / service', 'Retail'], 28: ['Parking lot / MH park', 'Other'],
  33: ['Nightclub / bar', 'Retail'], 39: ['Hotel / motel', 'Other'], 40: ['Vacant industrial', 'Land'], 41: ['Light manufacturing', 'Industrial'], 42: ['Heavy industrial', 'Industrial'],
  48: ['Warehouse / distribution', 'Industrial'], 49: ['Open storage', 'Industrial'], 71: ['Church', 'Other'], 73: ['Private hospital', 'Medical office'], 77: ['Club / lodge', 'Other'],
}
const dorInfo = code => { const n = parseInt(code, 10); return isNaN(n) ? null : (DOR[n] ? { code: n, label: DOR[n][0], type: DOR[n][1] } : { code: n, label: 'Use code ' + n, type: null }) }

/* ---------- Data ---------- */
async function loadTable(t) {
  const order = { contacts: 'name', conversations: 'talked_on', buyers: 'name', pins: 'created_at', properties: 'address', contact_phones: 'contact_id', holiday_notes: 'created_at', proposals: 'created_at' }[t]
  // Supabase returns at most 1,000 rows per request — page through so nothing is silently cut off
  const PAGE = 1000, rows = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from(t).select('*').order(order).order('id').range(from, from + PAGE - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  S[TABLE_KEY[t]] = rows
}
async function loadAll() { await Promise.all(Object.keys(TABLE_KEY).map(loadTable)) }
const reloadTimers = {}
let liveChannel = null
function subscribe() {
  if (liveChannel) return
  liveChannel = sb.channel('crm-live-' + Math.random().toString(36).slice(2, 8))
  liveChannel
    .on('postgres_changes', { event: '*', schema: 'public' }, payload => {
      const t = payload.table; if (!TABLE_KEY[t]) return
      clearTimeout(reloadTimers[t])
      reloadTimers[t] = setTimeout(async () => { try { await loadTable(t); render({ soft: true }) } catch (e) { console.warn(e) } }, 300)
    })
    .subscribe(status => { S.live = status === 'SUBSCRIBED'; paintLive() })
}
function paintLive() {
  const n = document.querySelector('.live'); if (!n) return
  n.className = 'live' + (S.live ? ' on' : '')
  n.title = S.live ? 'Live — changes show up automatically' : 'Connecting…'
}

/* ---------- Auth ---------- */
async function boot() {
  const { data } = await sb.auth.getSession()
  S.session = data.session
  sb.auth.onAuthStateChange((_e, session) => {
    const was = !!S.session; S.session = session
    if (!!session !== was) start()
  })
  start()
}
let starting = false
async function start() {
  if (starting) return
  starting = true
  try { await startInner() } finally { starting = false }
}
async function startInner() {
  const app = document.getElementById('app')
  if (!S.session) {
    if (liveChannel) { sb.removeChannel(liveChannel); liveChannel = null }
    app.replaceChildren(loginView()); return
  }
  app.replaceChildren(el('div', { class: 'login' }, el('div', { class: 'card' }, el('p', { class: 'muted', text: 'Loading your CRM…' }))))
  try {
    const { data: me } = await sb.from('app_users').select('email').limit(1)
    if (!me || !me.length) { app.replaceChildren(deniedView()); return }
    await loadAll()
    try { subscribe() } catch (e) { console.warn('live updates', e) }
    render()
    locateMissing()
  } catch (e) {
    app.replaceChildren(el('div', { class: 'login' }, el('div', { class: 'card stack' },
      el('h1', { text: 'Couldn’t load the CRM' }), el('p', { class: 'err', text: e.message || String(e) }),
      el('button', { class: 'btn', onclick: () => start() }, 'Try again'))))
  }
}
function loginView() {
  let mode = 'in'
  const email = el('input', { type: 'email', autocomplete: 'email', required: true, value: 'rogersreconsultingllc@gmail.com' })
  const pw = el('input', { type: 'password', autocomplete: 'current-password', required: true, minlength: 8 })
  const err = el('div', { class: 'err' }), note = el('div', { class: 'ok' })
  const go = el('button', { class: 'btn primary', type: 'submit' }, 'Sign in')
  const toggle = el('button', { class: 'btn ghost small', type: 'button' }, 'First time here? Create your password')
  const forgot = el('button', { class: 'btn ghost small', type: 'button' }, 'Forgot password')
  toggle.onclick = () => {
    mode = mode === 'in' ? 'up' : 'in'
    go.textContent = mode === 'in' ? 'Sign in' : 'Create account'
    toggle.textContent = mode === 'in' ? 'First time here? Create your password' : 'Have a password? Sign in'
    pw.autocomplete = mode === 'in' ? 'current-password' : 'new-password'
    err.textContent = ''; note.textContent = ''
  }
  forgot.onclick = async () => {
    err.textContent = ''; note.textContent = ''
    const { error } = await sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: location.origin })
    if (error) err.textContent = error.message; else note.textContent = 'Check your email for a reset link.'
  }
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault(); err.textContent = ''; note.textContent = ''; go.disabled = true
    try {
      if (mode === 'in') {
        const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value })
        if (error) throw error
      } else {
        const { data, error } = await sb.auth.signUp({ email: email.value.trim(), password: pw.value, options: { emailRedirectTo: location.origin } })
        if (error) throw error
        if (!data.session) note.textContent = 'Account created. Click the confirmation link in your email, then come back and sign in.'
      }
    } catch (x) { err.textContent = x.message || String(x) } finally { go.disabled = false }
  } },
    el('label', { class: 'f' }, 'Email', email), el('label', { class: 'f' }, 'Password', pw),
    err, note, go, el('div', { class: 'actions' }, toggle, forgot))
  return el('div', { class: 'login' }, el('div', { class: 'card stack' },
    el('div', null, el('h1', { text: 'Cole CRM' }), el('p', { class: 'muted', text: 'Sign in to your contacts, pipeline and map.' })), form))
}
function deniedView() {
  return el('div', { class: 'login' }, el('div', { class: 'card stack' },
    el('h1', { text: 'No access' }),
    el('p', { class: 'muted', text: `${S.session?.user?.email} isn’t on the CRM’s allowed list.` }),
    el('button', { class: 'btn', onclick: () => sb.auth.signOut() }, 'Sign out')))
}

/* ---------- Ambient layer: drifting glow bubbles, rising sparkles, mouse parallax, ripples, count-up numbers ---------- */
const REDUCED = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
function mountAmbient() {
  if (document.querySelector('.ambient')) return
  const rnd = (x, y) => x + Math.random() * (y - x)
  const svg = (cls, vb, inner) => { const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); n.setAttribute('class', cls); n.setAttribute('viewBox', vb); n.setAttribute('preserveAspectRatio', 'none'); n.innerHTML = inner; return n }
  // A wave line repeated twice so it can slide forever
  const waveD = (w, amp, y, n) => { let d = `M0 ${y}`; const step = w / n; for (let i = 0; i < n; i++) d += ` q ${step / 4} ${-amp} ${step / 2} 0 t ${step / 2} 0`; return d }
  const stars = el('div', { class: 'stars' })
  for (let i = 0; i < 90; i++) { const sz = rnd(1, 2.6); stars.append(el('i', { style: `left:${rnd(0, 100)}%;top:${rnd(0, 42)}%;width:${sz}px;height:${sz}px;animation-duration:${rnd(2.5, 7)}s;animation-delay:-${rnd(0, 7)}s;opacity:${rnd(.3, .9).toFixed(2)}` })) }
  const glint = el('div', { class: 'glint' })
  for (let i = 0; i < 26; i++) { const y = i / 26, w = 14 + y * 120 * rnd(.6, 1.2); glint.append(el('i', { style: `top:${(y * 100).toFixed(1)}%;width:${w.toFixed(0)}px;margin-left:${(-w / 2 + rnd(-18, 18) * y).toFixed(0)}px;animation-delay:-${rnd(0, 3).toFixed(2)}s;animation-duration:${rnd(1.8, 3.6).toFixed(2)}s` })) }
  const swells = el('div', { class: 'swells' }, [0, 1, 2, 3, 4].map(i => svg('swell sw' + i, '0 0 1200 20', `<path d="${waveD(1200, 3 + i * 1.6, 10, 8 + i)}" fill="none" stroke="rgba(170,210,255,${(.10 + i * .04).toFixed(2)})" stroke-width="${1 + i * .4}"/>`)))
  const sand = svg('sand', '0 0 1200 200', `<defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop class="sd1" offset="0" stop-color="#5b5040"/><stop class="sd2" offset=".25" stop-color="#3f372b"/><stop class="sd3" offset="1" stop-color="#1f1b15"/></linearGradient></defs>
    <path d="M0 40 C 200 10, 380 60, 600 34 S 980 12, 1200 38 V200 H0 Z" fill="url(#sg)"/><path d="M0 40 C 200 10, 380 60, 600 34 S 980 12, 1200 38" fill="none" stroke="rgba(255,240,215,.10)" stroke-width="2"/>`)
  const wash = (cls) => svg('wash ' + cls, '0 0 1200 120', `<defs><linearGradient id="wg${cls}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(235,245,255,.75)"/><stop offset=".18" stop-color="rgba(150,200,235,.35)"/><stop offset="1" stop-color="rgba(40,110,160,0)"/></linearGradient></defs>
    <path d="M0 30 C 120 8, 220 40, 340 22 S 560 4, 700 26 S 960 44, 1080 20 S 1180 18, 1200 24 V120 H0 Z" fill="url(#wg${cls})"/>`)
  document.body.prepend(el('div', { class: 'ambient beach', 'aria-hidden': 'true' },
    el('div', { class: 'sky' }), stars, el('div', { class: 'sun' }), el('div', { class: 'moon' }), el('div', { class: 'horizon-glow' }),
    el('div', { class: 'sea' }, glint, swells),
    el('div', { class: 'shore' }, sand, el('div', { class: 'washes' }, wash('w1'), wash('w2'))),
    el('div', { class: 'palms' }, palmTree('p1', { lean: 70, fronds: 9, size: 1 }), palmTree('p2', { lean: -40, fronds: 8, size: .78 }), palmTree('p3', { lean: -85, fronds: 9, size: .95 }), palmTree('p4', { lean: 30, fronds: 7, size: .6 })),
    el('div', { class: 'daywash' }), el('div', { class: 'amb-spot' })))
  // Real-time rendered beach when the browser supports WebGL; the drawn scene above stays as the fallback
  // (The WebGL beach in beachgl.js is kept in the repo but switched off — Cole prefers the drawn beach.)
  applySky(); setInterval(applySky, 30000)
  if (REDUCED) return
  let raf = 0
  window.addEventListener('pointermove', e => {
    if (raf) return
    raf = requestAnimationFrame(() => {
      raf = 0
      const r = document.documentElement.style
      r.setProperty('--px', (e.clientX / innerWidth - .5).toFixed(3)); r.setProperty('--py', (e.clientY / innerHeight - .5).toFixed(3))
      r.setProperty('--mx', e.clientX + 'px'); r.setProperty('--my', e.clientY + 'px')
    })
  }, { passive: true })
  // Ripple on buttons, chips and tabs
  document.addEventListener('pointerdown', e => {
    const b = e.target.closest?.('.btn, .chip, .tabs button, .side-nav button, .oc, .tchip, .lx-pill, .item')
    if (!b || b.disabled) return
    const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 1.6
    const ink = el('span', { class: 'ripple', style: `width:${d}px;height:${d}px;left:${e.clientX - r.left - d / 2}px;top:${e.clientY - r.top - d / 2}px` })
    if (getComputedStyle(b).position === 'static') b.style.position = 'relative'
    b.style.overflow = 'hidden'; b.append(ink); setTimeout(() => ink.remove(), 650)
  })
}
// Time of day for the drawn beach: colours, sun and moon follow the real clock (St. Pete sunrise/sunset).
// ?hour=17.5 in the address previews another time.
const SKY_KEYS = [
  [-.25, { sky1: '#040b1c', sky2: '#08183a', sky3: '#0f2d58', sky4: '#1f4f7e', sea1: '#1a4a78', sea2: '#0f3460', sea3: '#0a284c', sea4: '#0b2d4f', sd1: '#5b5040', sd2: '#3f372b', sd3: '#1f1b15', trunk: '#050c18', frond: '#050c18', warm: 0, stars: 1 }],
  [-.06, { sky1: '#0b1433', sky2: '#2a2a5c', sky3: '#6a4a78', sky4: '#d9876a', sea1: '#6a5a7a', sea2: '#2c3560', sea3: '#16284a', sea4: '#12284a', sd1: '#6e5a4a', sd2: '#4a3d33', sd3: '#261f1a', trunk: '#0b0f1d', frond: '#0b0f1d', warm: .35, stars: .35 }],
  [.08, { sky1: '#2a3f7a', sky2: '#6c6f9e', sky3: '#e39a73', sky4: '#ffc78a', sea1: '#f0b27e', sea2: '#5d6f99', sea3: '#2c4f78', sea4: '#24486a', sd1: '#c49a70', sd2: '#9c7652', sd3: '#5c4532', trunk: '#2a2218', frond: '#1d2a1e', warm: .55, stars: 0 }],
  [.45, { sky1: '#1f5fae', sky2: '#3f86cf', sky3: '#7fb7e6', sky4: '#cfe7f7', sea1: '#8fd0e8', sea2: '#2f9cc0', sea3: '#1b7aa5', sea4: '#17739a', sd1: '#f0dcb4', sd2: '#dcc392', sd3: '#b89c6e', trunk: '#6b5236', frond: '#2f6b3a', warm: 0, stars: 0 }],
]
const hexMix = (a, b, k) => { const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); const A = p(a), B = p(b); return '#' + A.map((v, i) => Math.round(v + (B[i] - v) * k).toString(16).padStart(2, '0')).join('') }
function applySky() {
  const forced = parseFloat(new URLSearchParams(location.search).get('hour'))
  const d = new Date(), hour = isNaN(forced) ? d.getHours() + d.getMinutes() / 60 : forced
  const HZ = .40, st = skyState(hour, HZ), SE = st.SE
  let i = 0; while (i < SKY_KEYS.length - 2 && SE > SKY_KEYS[i + 1][0]) i++
  const [e0, A] = SKY_KEYS[i], [e1, B] = SKY_KEYS[i + 1]
  const k = Math.max(0, Math.min(1, (SE - e0) / (e1 - e0)))
  const r = document.documentElement.style
  for (const key in A) r.setProperty('--' + key, typeof A[key] === 'number' ? (A[key] + (B[key] - A[key]) * k).toFixed(3) : hexMix(A[key], B[key], k))
  const sunUp = Math.max(0, Math.min(1, (SE + .06) / .1))
  const gold = Math.max(0, Math.min(1, 1 - Math.abs(SE - .06) / .2))
  r.setProperty('--sunx', (st.sun[0] * 100).toFixed(2) + '%'); r.setProperty('--suny', ((1 - st.sun[1]) * 100).toFixed(2) + '%')
  r.setProperty('--sunop', sunUp.toFixed(3)); r.setProperty('--gold', gold.toFixed(3))
  r.setProperty('--moonx', (st.moon[0] * 100).toFixed(2) + '%'); r.setProperty('--moony', ((1 - st.moon[1]) * 100).toFixed(2) + '%'); r.setProperty('--ma', st.MA.toFixed(3))
  const sunLight = SE > -.04
  r.setProperty('--lx', ((sunLight ? st.sun[0] : st.moon[0]) * 100).toFixed(2) + '%')
  r.setProperty('--glint', sunLight ? (gold > .4 ? 'rgba(255,205,150,.95)' : 'rgba(255,255,245,.95)') : 'rgba(255,248,225,.85)')
  r.setProperty('--glintop', (sunLight ? sunUp : st.MA).toFixed(3))
  r.setProperty('--day', Math.max(0, Math.min(1, (SE + .05) / .4)).toFixed(3))
}
// A palm tree silhouette (SVG): tapered curved trunk with rings, coconuts, and feathery fronds that sway
function palmTree(cls, { lean = 60, fronds = 8, size = 1 } = {}) {
  const NS = 'http://www.w3.org/2000/svg', W = 500, H = 800
  const base = [250, 800], top = [250 + lean, 150]
  const ctrl = [250 - lean * .35, 430]
  const q = (a, b, c, t) => (1 - t) * (1 - t) * a + 2 * (1 - t) * t * b + t * t * c
  // trunk outline: offset the curve left/right, wider at the base
  const L = [], Rr = []
  for (let i = 0; i <= 24; i++) {
    const t = i / 24, x = q(base[0], ctrl[0], top[0], t), y = q(base[1], ctrl[1], top[1], t)
    const dx = 2 * (1 - t) * (ctrl[0] - base[0]) + 2 * t * (top[0] - ctrl[0]), dy = 2 * (1 - t) * (ctrl[1] - base[1]) + 2 * t * (top[1] - ctrl[1])
    const len = Math.hypot(dx, dy), nx = -dy / len, ny = dx / len, w = 30 - 19 * t + 4 * Math.sin(Math.PI * t * 3) * (1 - t)
    L.push([x + nx * w, y + ny * w]); Rr.push([x - nx * w, y - ny * w])
  }
  const trunk = 'M' + L.map(p => p.map(v => v.toFixed(1)).join(' ')).join(' L') + ' L' + Rr.reverse().map(p => p.map(v => v.toFixed(1)).join(' ')).join(' L') + ' Z'
  let rings = ''
  for (let i = 1; i < 22; i++) { const a = L[i], b = Rr[Rr.length - 1 - i]; rings += `M${a[0].toFixed(1)} ${a[1].toFixed(1)} Q ${((a[0] + b[0]) / 2).toFixed(1)} ${((a[1] + b[1]) / 2 + 5).toFixed(1)} ${b[0].toFixed(1)} ${b[1].toFixed(1)} ` }
  // fronds: a drooping midrib with leaflets hanging off both sides
  let fr = ''
  for (let f = 0; f < fronds; f++) {
    const ang = (-170 + (f / (fronds - 1)) * 160 + (Math.random() - .5) * 14) * Math.PI / 180
    const len = 210 + Math.random() * 70, droop = 90 + Math.random() * 70
    const ex = top[0] + Math.cos(ang) * len, ey = top[1] + Math.sin(ang) * len * .55 + droop
    const cx = top[0] + Math.cos(ang) * len * .55, cy = top[1] + Math.sin(ang) * len * .6 - 40
    let d = `M${top[0]} ${top[1]} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)} `
    for (let i = 2; i <= 40; i++) {
      const t = i / 40, x = q(top[0], cx, ex, t), y = q(top[1], cy, ey, t)
      const dx = 2 * (1 - t) * (cx - top[0]) + 2 * t * (ex - cx), dy = 2 * (1 - t) * (cy - top[1]) + 2 * t * (ey - cy)
      const l = Math.hypot(dx, dy), ux = dx / l, uy = dy / l, leaf = 62 * Math.sin(Math.PI * Math.min(1, t * 1.1)) + 8
      for (const sgn of [1, -1]) { const lx = x + (-uy * sgn * .55 + ux * .35) * leaf, ly = y + (ux * sgn * .55 + uy * .35) * leaf + leaf * .85; d += `M${x.toFixed(1)} ${y.toFixed(1)} L${lx.toFixed(1)} ${ly.toFixed(1)} ` }
    }
    fr += `<path class="frond" style="animation-delay:-${(Math.random() * 6).toFixed(2)}s;animation-duration:${(5 + Math.random() * 3).toFixed(2)}s" d="${d}"/>`
  }
  const nuts = [[-12, 14], [10, 18], [-2, 26]].map(([x, y]) => `<circle cx="${top[0] + x}" cy="${top[1] + y}" r="9"/>`).join('')
  const svg = document.createElementNS(NS, 'svg')
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'palm ' + cls); svg.style.setProperty('--s', size)
  svg.innerHTML = `<path class="trunk" d="${trunk}"/><path class="rings" d="${rings}"/>
    <g class="crown" style="transform-origin:${top[0]}px ${top[1]}px">${fr}<g class="nuts">${nuts}</g></g>`
  return svg
}
// Big numbers count up when a page opens
function countUp(root) {
  if (REDUCED) return
  root.querySelectorAll('.stat b, .kpi-v, .lx-stat b, .lx-ringtxt b').forEach(n => {
    const m = n.textContent.trim().match(/^(\d[\d,]*)(\.\d+)?(%?)$/)
    if (!m) return
    const end = parseFloat((m[1] + (m[2] || '')).replace(/,/g, '')), dec = (m[2] || '').length - 1, suf = m[3]
    if (!(end > 0)) return
    const t0 = performance.now(), dur = 700 + Math.min(600, end * 4)
    const step = t => { const k = Math.min(1, (t - t0) / dur), v = end * (1 - Math.pow(1 - k, 3)); n.textContent = (dec > 0 ? v.toFixed(dec) : Math.round(v).toLocaleString()) + suf; if (k < 1) requestAnimationFrame(step) }
    requestAnimationFrame(step)
  })
}
mountAmbient()

/* ---------- Desktop app (installable) ---------- */
const INSTALL = { prompt: null }
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => { }))
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); INSTALL.prompt = e; if (S.session) render({ soft: true }) })
window.addEventListener('appinstalled', () => { INSTALL.prompt = null; toast('Cole CRM installed — open it from your Start menu or Dock'); render({ soft: true }) })
async function installApp() { const p = INSTALL.prompt; if (!p) return; p.prompt(); try { await p.userChoice } catch { } INSTALL.prompt = null; render({ soft: true }) }

/* ---------- Shell ---------- */
const TABS = [['today', 'Today'], ['contacts', 'Contacts'], ['prospects', 'Prospects'], ['pipeline', 'Pipeline'], ['proposals', 'Proposals'], ['map', 'Map'], ['calendar', 'Calendar'], ['buyers', 'Buyers'], ['meetings', 'Meetings'], ['second', '2nd meetings / Proposals'], ['notes', 'Notes'], ['holiday', 'Holiday notes'], ['kpis', 'KPIs'], ['caps', 'Cap Rates'], ['import', 'Import list']]
function dueCount() { const T = ymd(today()); return S.contacts.filter(c => c.next_follow_up && c.next_follow_up <= T).length }

// Layout: 'side' (sidebar, default), 'compact' (icon-only sidebar) or 'classic' (original top tabs) — picked in the Look panel
const LAYOUTS = [['side', 'Sidebar', 'Full sidebar with labels on the left'], ['compact', 'Compact', 'Slim icon sidebar — more room for your lists'], ['classic', 'Top tabs', 'The original layout: tabs across the top']]
const layout = () => { try { return localStorage.getItem('layout') || 'side' } catch { return 'side' } }
function setLayout(v) { try { localStorage.setItem('layout', v) } catch { } ; toast((LAYOUTS.find(l => l[0] === v) || [, 'Sidebar'])[1] + ' layout'); render(); if (DRAWER.kind === 'look') openLook() }
// Background: plain colours (default navy) or the animated beach
const BGS = [['navy', 'Navy', '#0a1830'], ['midnight', 'Midnight', '#06090f'], ['charcoal', 'Charcoal', '#17191d'], ['slate', 'Slate', '#1b2531'], ['green', 'Deep green', '#0c1d18'], ['plum', 'Plum', '#1a1426'], ['beach', 'Beach (animated)', 'linear-gradient(180deg,#1f5fae,#7fb7e6 55%,#2f9cc0 56%,#dcc392 85%)']]
const bgPick = () => { try { const v = localStorage.getItem('bg'); return BGS.some(b => b[0] === v) ? v : 'navy' } catch { return 'navy' } }
function applyBg() {
  const v = bgPick(), b = BGS.find(x => x[0] === v)
  BGS.forEach(([k]) => document.body.classList.toggle('bg-' + k, k === v))
  document.body.classList.toggle('bg-plain', v !== 'beach')
  if (v !== 'beach') document.documentElement.style.setProperty('--plain-bg', b[2])
}
function setBg(v) { try { localStorage.setItem('bg', v) } catch { } ; applyBg(); toast((BGS.find(b => b[0] === v) || [, 'Navy'])[1] + ' background'); if (DRAWER.kind === 'look') openLook() }
function openLook() {
  DRAWER.kind = 'look'; DRAWER.id = null
  const cur = bgPick(), L = layout()
  showDrawer(el('div', null,
    el('h2', { text: 'Look' }),
    el('div', { class: 'section-title', text: 'Background' }),
    el('div', { class: 'look-grid' }, BGS.map(([k, label, sw]) => el('button', { class: 'look-tile' + (k === cur ? ' on' : ''), onclick: () => setBg(k) },
      el('i', { class: 'look-sw', style: 'background:' + sw }), el('span', { text: label })))),
    el('div', { class: 'section-title', style: 'margin-top:20px', text: 'Layout' }),
    el('div', { class: 'look-list' }, LAYOUTS.map(([k, label, sub]) => el('button', { class: 'look-row' + (k === L ? ' on' : ''), onclick: () => setLayout(k) },
      el('i', { class: 'look-lay ' + k }, el('b'), el('u')), el('span', null, el('b', { text: label }), el('small', { text: sub }))))),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin-top:16px', text: 'Saved on this device. Your data doesn’t change.' })))
}
applyBg() // before the first render, so the login screen gets the chosen background too
const ICONS = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  contacts: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18.5 14.8c1.7.8 2.7 2.6 3 5.2"/>',
  prospects: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>',
  pipeline: '<rect x="3" y="4" width="4.5" height="16" rx="1.5"/><rect x="9.75" y="4" width="4.5" height="11" rx="1.5"/><rect x="16.5" y="4" width="4.5" height="6.5" rx="1.5"/>',
  proposals: '<path d="M4 12.5C4 9 7.4 6.5 11.5 6.5c1 0 2 .1 2.9.4L17.5 5v3.4c1 .8 1.7 1.7 2 2.8H21v4h-1.9c-.5.9-1.2 1.6-2.1 2.2V20h-3v-1.5a11 11 0 0 1-4.5 0V20h-3v-2.7C4.9 16.2 4 14.5 4 12.5z"/><path d="M9.5 9.5h4"/><circle cx="16" cy="11.5" r=".6"/>',
  map: '<path d="M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 9.5h17M8 3v4M16 3v4"/>',
  buyers: '<rect x="3" y="7.5" width="18" height="12.5" rx="2"/><path d="M9 7.5V5.5a1.5 1.5 0 0 1 1.5-1.5h3A1.5 1.5 0 0 1 15 5.5v2M3 12.5h18"/>',
  meetings: '<path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9z"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16M7 3.5c0 1 .8 1.3.8 2.3S7 7 7 7M11 3.5c0 1 .8 1.3.8 2.3S11 7 11 7"/>',
  notes: '<path d="M6 3.5h9l4 4v13H6z"/><path d="M15 3.5v4h4M9 12h7M9 15.5h7"/>',
  holiday: '<rect x="3.5" y="9" width="17" height="11.5" rx="1.5"/><path d="M12 9v11.5M3.5 13h17M12 9c-1.5-3.5-5.5-4-5.5-1.5S10 9 12 9zm0 0c1.5-3.5 5.5-4 5.5-1.5S14 9 12 9z"/>',
  kpis: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  second: '<path d="M8 3v3M16 3v3M4 8h16"/><rect x="4" y="5" width="16" height="16" rx="2"/><path d="M10 13.5a2 2 0 1 1 3.2 1.6L10 18h4"/>',
  import: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v2.5A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5V17"/>',
  caps: '<path d="M19 5L5 19"/><circle cx="7" cy="7" r="2.5"/><circle cx="17" cy="17" r="2.5"/>',
}
const ico = k => { const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); n.setAttribute('viewBox', '0 0 24 24'); n.setAttribute('class', 'ico'); n.setAttribute('aria-hidden', 'true'); n.innerHTML = ICONS[k] || ''; return n }

let RENDERED_TAB = null
function render({ soft } = {}) {
  const app = document.getElementById('app')
  const enter = !soft && S.tab !== RENDERED_TAB; RENDERED_TAB = S.tab
  const due = dueCount()
  const L = layout(), sideL = L === 'side' || L === 'compact'
  applyBg()
  document.body.classList.toggle('layout-side', sideL)
  document.body.classList.toggle('layout-compact', L === 'compact')
  document.body.classList.toggle('layout-classic', !sideL)
  const gsearch = el('label', { class: 'gsearch' },
    el('span', { class: 'gs-icon', 'aria-hidden': 'true', text: '⌕' }),
    el('input', { type: 'search', placeholder: 'Search clients, buildings, notes, phone…', 'aria-label': 'Search', value: S.q, 'data-keep': 'gq',
      oninput: e => { S.q = e.target.value; if (S.tab !== 'contacts') { S.tab = 'contacts'; localStorage.setItem('tab', 'contacts') } render({ soft: true }) } }),
    el('kbd', { text: 'Ctrl K' }))
  const callBtn = () => el('button', { class: 'btn small ghost callwith', title: 'Choose what phone links open', onclick: () => {
    const next = callWith() === 'webex' ? 'phone' : 'webex'
    try { localStorage.setItem('callWith', next) } catch { }
    toast(next === 'webex' ? 'Phone numbers now open Webex' : 'Phone numbers now open your phone app')
    render({ soft: true }); if (DRAWER.kind) refreshDrawer(true)
  } }, callWith() === 'webex' ? 'Webex' : 'Phone')
  const cmBtn = () => el('button', { class: 'btn small ghost callwith' + (callModeOn() ? ' on' : ''), title: 'Choose whether clicking a number opens Call Mode', onclick: toggleCallMode }, callModeOn() ? 'On' : 'Off')
  const installBtn = () => INSTALL.prompt ? el('button', { class: 'btn small ghost', title: 'Install Cole CRM as a desktop app', onclick: installApp }, 'Install app') : null
  const sideSettingsOpen = () => { try { return localStorage.getItem('sideSettings') === '1' } catch { return false } }
  let top
  if (sideL) {
    const compact = L === 'compact'
    const T = ymd(today())
    const hr = new Date().getHours(), greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening'
    top = el('header', { class: 'top topline' },
      el('div', { class: 'greet' }, el('span', { text: greet + ', Cole' }), el('small', { text: new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) })),
      gsearch,
      el('div', { class: 'right' }, el('div', { class: 'live' }, el('i'), el('span', { text: 'Live' })), installBtn(), el('button', { class: 'btn small primary', onclick: () => openContactForm() }, 'New contact')))
    const side = el('aside', { class: 'side' },
      el('button', { class: 'logo', title: 'Today', onclick: () => go('today') }, compact ? 'CR' : 'Cole Rogers'),
      compact ? null : el('div', { class: 'side-sub', text: 'Marcus & Millichap' }),
      el('nav', { class: 'side-nav' }, TABS.map(([k, label]) => el('button', { class: S.tab === k ? 'on' : '', title: label, onclick: () => go(k) }, ico(k), el('span', { text: label }),
        k === 'today' && due ? el('b', { class: 'count', text: due }) : null))),
      compact
        ? el('div', { class: 'side-foot' },
          el('button', { class: 'btn small ghost', title: 'Background & layout', onclick: openLook }, '◐'),
          el('button', { class: 'btn small ghost', title: 'Sign out', onclick: () => sb.auth.signOut() }, '⏻'))
        : el('div', { class: 'side-foot' + (sideSettingsOpen() ? ' open' : '') },
          // Settings fold away so every tab fits; tap Settings to show them
          el('button', { class: 'side-settings', onclick: () => { try { localStorage.setItem('sideSettings', sideSettingsOpen() ? '0' : '1') } catch { } ; render({ soft: true }) } }, el('span', { text: '⚙ Settings' }), el('i', { text: sideSettingsOpen() ? '▾' : '▸' })),
          el('div', { class: 'side-row' }, el('span', { class: 'muted', text: 'Calls open in' }), callBtn()),
        el('div', { class: 'side-row' }, el('span', { class: 'muted', text: 'Call Mode' }), cmBtn()),
        el('div', { class: 'side-row' }, el('span', { class: 'muted', text: 'Voice check' }), el('button', { class: 'btn small ghost callwith' + (voiceLevel() ? ' on' : ''), title: 'Teach the CRM how loud your voice is so it ignores other people', onclick: openVoiceCheck }, voiceLevel() ? 'Set' : 'Run')),
          el('div', { class: 'side-row' }, el('span', { class: 'muted', text: 'Background & layout' }), el('button', { class: 'btn small ghost', onclick: openLook }, 'Look')),
          el('button', { class: 'btn small ghost signout', onclick: () => sb.auth.signOut() }, 'Sign out')))
    const main = el('main', { class: (S.tab === 'map' ? 'full' : S.tab === 'pipeline' && S.pipeMode === 'board' ? 'wide' : '') + (enter ? ' enter' : '') })
    return finishRender({ soft, app, top, main, wrap: m => el('div', { class: 'shell' }, side, el('div', { class: 'content' }, top, m)) })
  }
  top = el('header', { class: 'top' },
    el('div', { class: 'topbar' },
      el('button', { class: 'logo', onclick: () => go('today') }, 'Cole Rogers'),
      gsearch,
      el('div', { class: 'right' },
        el('div', { class: 'live' }, el('i'), el('span', { text: 'Live' })),
        callBtn(), cmBtn(), installBtn(),
        el('button', { class: 'btn small ghost', title: 'Background & layout', onclick: openLook }, 'Look'),
        el('button', { class: 'btn small primary', onclick: () => openContactForm() }, 'New contact'),
        el('button', { class: 'btn small ghost signout', onclick: () => sb.auth.signOut() }, 'Sign out'))),
    el('nav', { class: 'tabs' }, TABS.map(([k, label]) => el('button', { class: S.tab === k ? 'on' : '', onclick: () => go(k) }, label,
      k === 'today' && due ? el('span', { class: 'count', text: due }) : null))))
  const main = el('main', { class: (S.tab === 'map' ? 'full' : S.tab === 'pipeline' && S.pipeMode === 'board' ? 'wide' : '') + (enter ? ' enter' : '') })
  return finishRender({ soft, app, top, main, wrap: null })
}
function finishRender({ soft, app, top, main, wrap }) {
  const view = { today: todayView, contacts: contactsView, prospects: prospectsView, pipeline: pipelineView, calendar: calendarView, map: mapView, buyers: buyersView, meetings: meetingsView, notes: notesView, holiday: holidayView, kpis: kpiView, caps: capView, import: importView, second: secondView, proposals: proposalsView }[S.tab] || todayView
  const active = document.activeElement
  const focused = soft && active && active.dataset && active.dataset.keep
  const caret = focused ? active.selectionStart : null
  const scrollY = soft ? window.scrollY : 0
  const sideScroll = soft ? document.querySelector('.side-nav')?.scrollTop : 0
  const boardScroll = soft ? document.querySelector('.board')?.scrollLeft : 0
  main.append(view())
  if (wrap) app.replaceChildren(wrap(main)); else app.replaceChildren(top, main)
  document.documentElement.style.setProperty('--top-h', top.offsetHeight + 'px')
  if (main.classList.contains('enter')) countUp(main)
  paintLive()
  if (soft) { window.scrollTo(0, scrollY); const b = document.querySelector('.board'); if (b && boardScroll) b.scrollLeft = boardScroll; const sn = document.querySelector('.side-nav'); if (sn && sideScroll) sn.scrollTop = sideScroll }
  if (focused) { const n = document.querySelector(`[data-keep="${focused}"]`); if (n) { n.focus(); try { n.setSelectionRange(caret, caret) } catch { } } }
  if (S.tab === 'map') requestAnimationFrame(() => { MAP.map?.invalidateSize(); refreshMap() })
  if (soft && DRAWER.kind) refreshDrawer()
}
function go(tab) { S.tab = tab; localStorage.setItem('tab', tab); render() }

/* ---------- Today ---------- */
function contactRow(c, { showDate = true, queue = null } = {}) {
  const T = today(), d = parse(c.next_follow_up)
  const late = d && d < T ? daysBetween(d, T) : 0
  const tel = telHref(c.phone)
  return el('li', { class: 'item' + (QUEUE.done.has(c.id) && queue ? ' done' : ''), onclick: () => queue ? startQueue(queue, c.id) : openContact(c.id) },
    el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }),
    el('div', { class: 'who' },
      el('div', { class: 'name' }, c.name, c.contact_type && c.contact_type !== 'Seller' ? el('span', { class: 'tag ' + c.contact_type, text: c.contact_type }) : null,
        late ? el('span', { class: 'late', text: late + 'd overdue' }) : null),
      el('div', { class: 'sub', text: [c.next_note, c.address].filter(Boolean).join(' · ') || '—' })),
    showDate ? el('div', { class: 'when', text: fmt(c.next_follow_up, { weekday: 'short', month: 'short', day: 'numeric' }) + (c.next_time ? ' · ' + fmtTime(c.next_time) : '') }) : null,
    tel ? el('a', { class: 'tel', href: tel, onclick: callListen(c), text: c.phone }) : null)
}
function todayView() {
  const T = today(), Ts = ymd(T), wk = new Date(T); wk.setDate(wk.getDate() + 7); const Ws = ymd(wk)
  const withDate = S.contacts.filter(c => c.next_follow_up).sort(byWhen)
  const overdue = withDate.filter(c => c.next_follow_up < Ts)
  const due = withDate.filter(c => c.next_follow_up === Ts)
  const week = withDate.filter(c => c.next_follow_up > Ts && c.next_follow_up <= Ws)
  const recent = [...S.convos].sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on)) || b.id - a.id).slice(0, 6)
  const active = S.props.filter(p => ['Meeting', 'BOV', 'Listing', 'Under contract'].includes(p.stage))
  // Opening a card from Overdue/Today walks through all of today's calls in order; Next 7 days walks that list
  const dueIds = [...overdue, ...due].map(c => c.id), weekIds = week.map(c => c.id)
  const block = (title, arr, empty, queue) => [el('div', { class: 'section-title', text: `${title} (${arr.length})` }),
    el('div', { class: 'card' }, arr.length ? el('ul', { class: 'list' }, arr.map(c => contactRow(c, { queue }))) : el('div', { class: 'empty', text: empty }))]
  const startBtns = dueIds.length ? el('div', { class: 'actions', style: 'margin-top:14px' },
      el('button', { class: 'btn primary', onclick: () => startQueue(dueIds, dueIds.find(id => !QUEUE.done.has(id)) || dueIds[0]) }, `Start calling (${dueIds.length})`),
      el('button', { class: 'btn listen-btn', title: 'Full-screen Call Mode: listens to your side and fills in the outcome and tags', onclick: () => { const id = dueIds.find(id => !QUEUE.done.has(id)) || dueIds[0]; startQueue(dueIds, id); openListen(contactById(id), { dial: true }) } }, `Start call block (${dueIds.length})`)) : null
  if (layout() === 'side') {
    const recentList = el('div', { class: 'card' }, recent.length ? el('ul', { class: 'list' }, recent.map(v => {
      const c = contactById(v.contact_id)
      return el('li', { class: 'item', onclick: () => c && openContact(c.id) },
        el('div', { class: 'who' }, el('div', { class: 'name', text: c ? c.name : v.contact_id }), el('div', { class: 'sub', text: v.notes })),
        el('div', { class: 'when', text: fmt(v.talked_on) }))
    })) : el('div', { class: 'empty', text: 'No conversations yet.' }))
    return el('div', { class: 'today2' },
      el('section', { class: 'today-main' },
        el('div', { class: 'head' }, el('div', null,
          el('div', { class: 'eyebrow', text: 'Today' }),
          el('h1', { text: overdue.length + due.length ? `${overdue.length + due.length} call${overdue.length + due.length === 1 ? '' : 's'} to make` : 'A clear day' }),
          el('p', { class: 'muted', text: T.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) })), startBtns),
        overdue.length ? block('Overdue', overdue, '', dueIds) : null,
        block('Today', due, 'Nothing scheduled for today.', dueIds),
        block('Next 7 days', week, 'Nothing in the next week.', weekIds)),
      el('aside', { class: 'today-side' },
        el('div', { class: 'stats stats-col' }, stat(due.length, 'Due today'), stat(overdue.length, 'Overdue'), stat(week.length, 'Next 7 days'), stat(active.length, 'Active deals', () => go('pipeline'))),
        active.length ? [el('div', { class: 'section-title', text: `Active deals (${active.length})` }), el('div', { class: 'card' }, el('ul', { class: 'list' }, active.slice(0, 6).map(propRow)))] : null,
        el('div', { class: 'section-title', text: 'Recent conversations' }), recentList))
  }
  return el('div', null,
    el('div', { class: 'head' }, el('div', null,
      el('h1', { text: T.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) }),
      el('p', { class: 'muted', text: overdue.length + due.length ? `${overdue.length + due.length} call${overdue.length + due.length === 1 ? '' : 's'} to make today` : 'No calls due today' }))),
    el('div', { class: 'stats' },
      stat(due.length, 'Due today'), stat(overdue.length, 'Overdue'), stat(week.length, 'Next 7 days'), stat(active.length, 'Active deals', () => go('pipeline'))),
    dueIds.length ? el('div', { class: 'actions', style: 'margin-top:14px' },
      el('button', { class: 'btn primary', onclick: () => startQueue(dueIds, dueIds.find(id => !QUEUE.done.has(id)) || dueIds[0]) }, `Start calling (${dueIds.length})`),
      el('button', { class: 'btn listen-btn', title: 'Full-screen Call Mode: listens to your side and fills in the outcome and tags', onclick: () => { const id = dueIds.find(id => !QUEUE.done.has(id)) || dueIds[0]; startQueue(dueIds, id); openListen(contactById(id), { dial: true }) } }, `Start call block (${dueIds.length})`)) : null,
    overdue.length ? block('Overdue', overdue, '', dueIds) : null,
    block('Today', due, 'Nothing scheduled for today.', dueIds),
    block('Next 7 days', week, 'Nothing in the next week.', weekIds),
    active.length ? [el('div', { class: 'section-title', text: `Active deals (${active.length})` }),
      el('div', { class: 'card' }, el('ul', { class: 'list' }, active.map(propRow)))] : null,
    el('div', { class: 'section-title', text: 'Recent conversations' }),
    el('div', { class: 'card' }, recent.length ? el('ul', { class: 'list' }, recent.map(v => {
      const c = contactById(v.contact_id)
      return el('li', { class: 'item', onclick: () => c && openContact(c.id) },
        el('div', { class: 'who' }, el('div', { class: 'name', text: c ? c.name : v.contact_id }), el('div', { class: 'sub', text: v.notes })),
        el('div', { class: 'when', text: fmt(v.talked_on) }))
    })) : el('div', { class: 'empty', text: 'No conversations yet.' })))
}
const stat = (n, label, onclick) => el('div', { class: 'card stat' + (onclick ? ' click' : ''), onclick }, el('b', { text: n }), el('span', { text: label }))

/* ---------- Contacts ---------- */
// Phone search: "941-628-2030", "(941) 628 2030", "6282030", "+1 941…" all match the same number
function phoneQuery(q) {
  q = String(q || '')
  if (/[a-z]/i.test(q)) return null // has letters → it's a name/address search
  let d = q.replace(/\D/g, '')
  if (d.length === 11 && d[0] === '1') d = d.slice(1)
  return d.length >= 4 ? d : null
}
const digitsOf = s => String(s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '')
const cardHasDigits = (c, d) => digitsOf(c.phone).includes(d) || digitsOf(c.phone_note).includes(d) || phonesFor(c.id).some(p => String(p.digits || '').includes(d))
const phoneLike = d => '*' + d.split('').join('*') + '*'
// Prospects with a matching number (any of their numbers) — shown under Contacts results
const PHQ = { q: null, rows: [], busy: false }
async function findProspectsByPhone(d) {
  if (PHQ.q === d) return
  PHQ.q = d; PHQ.busy = true; PHQ.rows = []
  const { data } = await sb.from('prospect_phones').select('phone, status, prospects(id, owner_name, company, property_address, city, status)').like('digits', `%${d}%`).limit(25)
  if (PHQ.q !== d) return
  PHQ.busy = false; PHQ.rows = (data || []).filter(r => r.prospects)
  if (S.tab === 'contacts') render({ soft: true })
}
function matches(c, q) {
  if (!q) return true
  const pd = phoneQuery(q.trim())
  if (pd) return cardHasDigits(c, pd)
  const hay = [c.name, c.company, c.phone, c.email, ...phonesFor(c.id).map(p => [p.person_name, p.role, p.notes].join(' ')), c.address, c.address_query, c.city, c.county, c.notes, c.next_note, c.contact_type,
    ...convosFor(c.id).map(v => v.notes), ...propsFor(c.id).map(p => [p.address, p.name, p.notes, p.stage, p.product_type].join(' '))].join(' ').toLowerCase()
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w))
}
function contactsView() {
  const list = S.contacts.filter(c => matches(c, S.q) && (!S.pri.size || S.pri.has(c.priority || 'C')) && (!S.type || c.contact_type === S.type))
    .sort((a, b) => (a.next_follow_up || '9999').localeCompare(b.next_follow_up || '9999') || a.name.localeCompare(b.name))
  return el('div', null,
    el('div', { class: 'head' }, el('div', null, el('h1', { text: 'Contacts' }), el('p', { class: 'muted', text: `${list.length} of ${S.contacts.length}` })),
      el('button', { class: 'btn primary', onclick: () => openContactForm() }, '+ New contact')),
    el('div', { class: 'filters' },
      el('input', { class: 'search', type: 'search', placeholder: 'Search name, address, notes, phone…', value: S.q, 'data-keep': 'q', oninput: e => { S.q = e.target.value; render({ soft: true }) } }),
      PRIS.map(p => el('button', { class: 'chip' + (S.pri.has(p) ? ' on' : ''), onclick: () => { S.pri.has(p) ? S.pri.delete(p) : S.pri.add(p); render() } }, p === 'M' ? 'On market' : p)),
      el('select', { class: 'chip', onchange: e => { S.type = e.target.value; render() } },
        el('option', { value: '', text: 'All types' }), TYPES.map(t => el('option', { value: t, text: t, selected: S.type === t })))),
    el('div', { class: 'card' }, list.length ? el('ul', { class: 'list' }, list.map(c => contactRow(c))) : el('div', { class: 'empty', text: 'No matches.' })),
    phoneMatchesCard())
}
function phoneMatchesCard() {
  const d = phoneQuery((S.q || '').trim())
  if (!d) { PHQ.q = null; return null }
  findProspectsByPhone(d)
  return el('div', null,
    el('div', { class: 'section-title', text: 'Prospects with this number' }),
    el('div', { class: 'card' }, PHQ.busy ? el('div', { class: 'empty', text: 'Searching prospects…' }) :
      PHQ.rows.length ? el('ul', { class: 'list' }, PHQ.rows.map(r => el('li', { class: 'item', onclick: () => { S.tab = 'prospects'; render(); openProspect(r.prospects.id) } },
        el('div', null,
          el('b', { text: r.prospects.owner_name || r.prospects.company || 'Unknown owner' }),
          el('div', { class: 'muted', text: [r.phone + (r.status && r.status !== 'Untested' ? ' · ' + r.status : ''), r.prospects.company, [r.prospects.property_address, r.prospects.city].filter(Boolean).join(', '), r.prospects.status].filter(Boolean).join(' · ') }))))) :
      el('div', { class: 'empty', text: 'No prospects with this number.' })))
}

/* ---------- Buyer matching ---------- */
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const countyOf = p => p.county || CITY_COUNTY[norm(p.city)] || null
function marketHit(p, markets) {
  const city = norm(p.city), county = norm(countyOf(p))
  return markets.some(m => {
    const k = norm(m).replace(/ county$/, '')
    if (k === 'tampa bay') return ['hillsborough', 'pinellas', 'pasco', 'manatee', 'sarasota'].includes(county)
    if (k === 'sarasota' || k === 'bradenton sarasota' || k === 'sarasota bradenton') return county === 'sarasota' || city === 'sarasota' || (k !== 'sarasota' && county === 'manatee')
    return k === city || k === county
  })
}
function typeHit(p, types) {
  const t = norm(p.product_type)
  if (!t) return null
  return types.some(x => { const k = norm(x); return t === k || t.includes(k) || k.includes(t) || (k === 'medical' && t.includes('medical')) })
}
const inRange = (v, lo, hi) => v == null ? null : (lo == null || v >= Number(lo)) && (hi == null || v <= Number(hi))
// Returns null (no match) or { level: 'match'|'possible', why: [...], unknown: [...] }
function buyerMatch(p, b) {
  if (!b || ['Dead', 'Closed'].includes(p.stage)) return null
  if (b.contact_id && b.contact_id === p.contact_id) return null
  const why = [], unknown = []
  const check = (label, res, detail) => { if (res === false) return false; if (res === null) unknown.push(label); else why.push(detail); return true }
  if ((b.markets || []).length && !check('market', marketHit(p, b.markets) ? true : false, p.city || countyOf(p))) return null
  if ((b.product_types || []).length && !check('type', typeHit(p, b.product_types) || false, p.product_type)) return null
  if ((b.min_sf != null || b.max_sf != null) && !check('size', inRange(p.building_sf != null ? Number(p.building_sf) : null, b.min_sf, b.max_sf), num(p.building_sf) + ' SF')) return null
  const price = p.asking_price ?? p.est_value
  if ((b.min_price != null || b.max_price != null) && !check('price', inRange(price != null ? Number(price) : null, b.min_price, b.max_price), moneyShort(price))) return null
  if (!why.length) return null
  return { level: unknown.length ? 'possible' : 'match', why, unknown }
}
const matchesForProp = p => S.buyers.map(b => ({ b, m: buyerMatch(p, b) })).filter(x => x.m).sort((a, c) => (a.m.level === 'match' ? 0 : 1) - (c.m.level === 'match' ? 0 : 1))
const matchesForBuyer = b => S.props.map(p => ({ p, m: buyerMatch(p, b) })).filter(x => x.m).sort((a, c) => (a.m.level === 'match' ? 0 : 1) - (c.m.level === 'match' ? 0 : 1))
function matchBadge(p) {
  const ms = matchesForProp(p); if (!ms.length) return null
  const strong = ms.filter(x => x.m.level === 'match').length
  return el('span', { class: 'match-badge' + (strong ? '' : ' weak'), title: ms.map(x => x.b.name).join(', ') }, `${ms.length} buyer${ms.length > 1 ? 's' : ''}`)
}
function matchList(items, render1) {
  return el('ul', { class: 'list' }, items.map(render1))
}

/* ---------- Pipeline ---------- */
function propMatches(p, q) {
  if (!q) return true
  const c = contactById(p.contact_id)
  const hay = [p.address, p.name, p.city, p.notes, p.stage, p.product_type, p.owner_of_record, p.parcel_id, c?.name, c?.company].join(' ').toLowerCase()
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w))
}
function propFacts(p) {
  return [p.product_type, p.building_sf ? num(p.building_sf) + ' SF' : null, p.year_built ? 'built ' + p.year_built : null,
    p.asking_price ? 'ask ' + moneyShort(p.asking_price) : p.est_value ? 'est ' + moneyShort(p.est_value) : null].filter(Boolean).join(' · ')
}
/* Property appraiser link for any property — saved link, else built from county + parcel, else that county's appraiser search */
const PA_HOME = {
  Sarasota: 'https://www.sc-pa.com/propertysearch', Manatee: 'https://www.manateepao.gov/search/', Pinellas: 'https://www.pcpao.gov/quick-search',
  Hillsborough: 'https://gis.hcpafl.org/propertysearch/', Pasco: 'https://search.pascopa.com/', Hernando: 'https://www.hernandopa-fl.us/',
  Charlotte: 'https://www.ccappraiser.com/', Polk: 'https://www.polkflpa.gov/', Lee: 'https://www.leepa.org/', Leon: 'https://www.leonpa.gov/',
  Collier: 'https://www.collierappraiser.com/', Citrus: 'https://www.citruspa.org/', DeSoto: 'https://www.desotopa.com/', Orange: 'https://ocpaweb.ocpafl.org/',
}
const paCounty = x => { const c = countyOf(x); return c ? String(c).replace(/\s*county$/i, '').trim() : null }
function paLinkFor(x) {
  if (!x) return null
  if (x.pa_link) return { url: x.pa_link.replace(/^http:/, 'https:'), exact: true }
  const county = paCounty(x), raw = String(x.parcel_id || '').trim(), d = raw.replace(/\D/g, '')
  if (raw && county === 'Sarasota' && d.length >= 9) return { url: 'https://www.sc-pa.com/propertysearch/parcel/details/' + d, exact: true }
  if (raw && county === 'Manatee' && d.length >= 7) return { url: 'https://www.manateepao.gov/parcel/?parid=' + d, exact: true }
  if (raw && county === 'Pinellas') {
    const pt = raw.split('-')
    const strap = pt.length === 6 ? pt[2] + pt[1] + pt[0] + pt[3] + pt[4] + pt[5] : d
    if (strap.length === 18) return { url: 'https://www.pcpao.gov/property-details?s=' + strap, exact: true }
  }
  if (raw && county === 'Pasco' && d.length >= 15) return { url: 'https://search.pascopa.com/parcel.aspx?parcel=' + raw.replace(/[^0-9A-Za-z]/g, ''), exact: true }
  if (raw && county === 'Hillsborough' && /^[0-9A-Z]{20,}$/.test(raw)) return { url: 'https://gis.hcpafl.org/propertysearch/#/parcel/basic/' + raw, exact: true }
  return county && PA_HOME[county] ? { url: PA_HOME[county], exact: false, county } : null
}
// A button: exact record when we know the parcel, otherwise the county's search page (address copied so you can paste it)
function paButton(x, { cls = 'btn small', label } = {}) {
  const pa = paLinkFor(x); if (!pa) return null
  const addr = [x.address, x.city].filter(Boolean).join(', ')
  return el('a', { class: cls, href: pa.url, target: '_blank', rel: 'noopener',
    title: pa.exact ? 'Open the county property appraiser record' : `Opens the ${pa.county} County appraiser search — the address is copied, just paste it`,
    onclick: e => { e.stopPropagation(); if (!pa.exact && addr) { try { navigator.clipboard.writeText(x.address || addr); toast('Address copied — paste it into the appraiser search') } catch { } } } },
    label || (pa.exact ? '🏛 Property appraiser' : `🏛 ${pa.county} appraiser search`))
}
function propRow(p) {
  const c = contactById(p.contact_id)
  return el('li', { class: 'item', onclick: () => openProperty(p.id) },
    el('span', { class: 'stage-dot s' + STAGES.indexOf(p.stage) }),
    el('div', { class: 'who' },
      el('div', { class: 'name' }, propTitle(p), el('span', { class: 'stage-tag s' + STAGES.indexOf(p.stage), text: p.stage }), matchBadge(p)),
      el('div', { class: 'sub', text: [c ? c.name : p.owner_of_record, propFacts(p)].filter(Boolean).join(' · ') || '—' })),
    paButton(p, { cls: 'btn small ghost pa-btn', label: '🏛' }),
    c?.next_follow_up ? el('div', { class: 'when', text: 'Call ' + fmt(c.next_follow_up) }) : null)
}
async function setStage(p, stage) {
  if (p.stage === stage) return
  const old = p.stage
  p.stage = stage; render({ soft: true })
  const { error } = await sb.from('properties').update({ stage, stage_updated_at: nowIso(), updated_at: nowIso() }).eq('id', p.id)
  if (error) { p.stage = old; render({ soft: true }); toast(error.message) } else toast(`${p.address} → ${stage}`)
}
function pipelineView() {
  const list = S.props.filter(p => propMatches(p, S.pipeQ))
  const head = el('div', { class: 'head' },
    el('div', null, el('h1', { text: 'Pipeline' }), el('p', { class: 'muted', text: `${S.props.filter(p => p.stage !== 'Dead' && p.stage !== 'Closed').length} open · ${S.props.length} properties` })),
    el('div', { class: 'actions' },
      el('div', { class: 'seg' }, ['board', 'list'].map(m => el('button', { class: S.pipeMode === m ? 'on' : '', onclick: () => { S.pipeMode = m; localStorage.setItem('pipeMode', m); render() } }, m === 'board' ? 'Board' : 'List'))),
      el('button', { class: 'btn primary', onclick: () => openPropertyForm() }, '+ Property')))
  const search = el('div', { class: 'filters' }, el('input', { class: 'search', type: 'search', placeholder: 'Search address, owner, notes, type…', value: S.pipeQ, 'data-keep': 'pq', oninput: e => { S.pipeQ = e.target.value; render({ soft: true }) } }))
  if (S.pipeMode === 'list') {
    const sorted = [...list].sort((a, b) => STAGES.indexOf(b.stage) % 7 - STAGES.indexOf(a.stage) % 7 || a.address.localeCompare(b.address))
    return el('div', null, head, search, el('div', { class: 'card' }, sorted.length ? el('ul', { class: 'list' }, sorted.map(propRow)) : el('div', { class: 'empty', text: 'No properties.' })))
  }
  const board = el('div', { class: 'board' }, STAGES.map((st, i) => {
    const cards = list.filter(p => p.stage === st)
    const total = cards.reduce((s, p) => s + Number(p.asking_price || p.est_value || 0), 0)
    const col = el('div', { class: 'col' + (st === 'Dead' ? ' dead' : ''), 'data-stage': st,
      ondragover: e => { e.preventDefault(); col.classList.add('over') }, ondragleave: () => col.classList.remove('over'),
      ondrop: e => { e.preventDefault(); col.classList.remove('over'); const p = propById(e.dataTransfer.getData('text/plain')); if (p) setStage(p, st) } },
      el('div', { class: 'col-head' }, el('span', { class: 'stage-dot s' + i }), el('b', { text: st }), el('span', { class: 'muted', text: cards.length }),
        total ? el('span', { class: 'muted col-total', text: moneyShort(total) }) : null),
      cards.map(p => {
        const c = contactById(p.contact_id)
        const sel = el('select', { class: 'stage-sel', onclick: e => e.stopPropagation(), onchange: e => setStage(p, e.target.value) }, STAGES.map(s => el('option', { value: s, text: s, selected: s === p.stage })))
        return el('div', { class: 'pcard', draggable: 'true', ondragstart: e => e.dataTransfer.setData('text/plain', String(p.id)), onclick: () => openProperty(p.id) },
          el('div', { class: 'pc-title', text: propTitle(p) }),
          c ? el('div', { class: 'pc-owner' }, el('span', { class: 'pri mini ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }), c.name) : p.owner_of_record ? el('div', { class: 'pc-owner muted', text: p.owner_of_record }) : null,
          propFacts(p) ? el('div', { class: 'pc-facts', text: propFacts(p) }) : null,
          matchBadge(p),
          el('div', { class: 'pc-foot' }, c?.next_follow_up ? el('span', { class: 'muted', text: 'Call ' + fmt(c.next_follow_up) }) : el('span'), sel))
      }),
      cards.length ? null : el('div', { class: 'col-empty', text: 'Drag a card here' }))
    return col
  }))
  return el('div', null, head, search, board)
}

/* ---------- Calendar ---------- */
function calendarView() {
  const m = S.calMonth, T = ymd(today())
  const start = new Date(m); start.setDate(1 - m.getDay())
  const byDay = {}
  for (const c of S.contacts) if (c.next_follow_up) (byDay[c.next_follow_up] ||= []).push(c)
  const grid = el('div', { class: 'grid' }, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => el('div', { class: 'dow', text: d })))
  for (let i = 0; i < 42; i++) {
    const d = new Date(start); d.setDate(start.getDate() + i); const k = ymd(d)
    const evs = (byDay[k] || []).sort(byWhen)
    grid.append(el('div', { class: 'cell' + (d.getMonth() !== m.getMonth() ? ' out' : '') + (k === T ? ' today' : '') },
      el('div', { class: 'd', text: d.getDate() }),
      evs.map(c => el('div', { class: 'ev', title: `${c.name} — ${c.next_note || ''}`, onclick: () => openContact(c.id) },
        el('span', { class: 'dot', style: `background:var(--${(c.priority || 'c').toLowerCase()})` }), el('span', { class: 'nm', text: (c.next_time ? fmtTime(c.next_time).replace(':00', '').replace(' ', '').toLowerCase() + ' ' : '') + c.name })))))
  }
  const shift = n => { S.calMonth = new Date(m.getFullYear(), m.getMonth() + n, 1); render() }
  return el('div', null,
    el('div', { class: 'head' }, el('div', { class: 'cal-head' },
      el('button', { class: 'btn small', onclick: () => shift(-1) }, '‹'),
      el('h2', { text: m.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) }),
      el('button', { class: 'btn small', onclick: () => shift(1) }, '›'),
      el('button', { class: 'btn small ghost', onclick: () => { S.calMonth = firstOfMonth(new Date()); render() } }, 'Today')),
      el('div', { class: 'muted', style: 'font-size:13px' }, 'Follow-ups by next call date')),
    grid)
}

/* ---------- Map ---------- */
const MAP = { map: null, node: null, propsLayer: null, pinsLayer: null, parcels: null, placing: null, showParcels: true, showPins: false, showProspects: false, showCold: false, showDead: false, q: '', cold: null }
// A property is a map lead when its owner is a contact you've talked to and ranked A/B/C
const talkedTo = id => S.convos.some(v => v.contact_id === id)
const isLead = p => { const c = contactById(p.contact_id); return !!(c && PRIS.includes(c.priority) && talkedTo(c.id)) }
function mapView() {
  if (!MAP.node) {
    MAP.node = el('div', { id: 'map' })
    MAP.map = L.map(MAP.node, { zoomControl: true }).setView(HOME, 12)
    esri.tiledMapLayer({ url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer', maxZoom: 21, maxNativeZoom: 19 }).addTo(MAP.map)
    esri.tiledMapLayer({ url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer', maxZoom: 21, maxNativeZoom: 19, opacity: .7 }).addTo(MAP.map)
    esri.tiledMapLayer({ url: 'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer', maxZoom: 21, maxNativeZoom: 19 }).addTo(MAP.map)
    MAP.parcels = L.layerGroup(COUNTY_LAYERS.map(c => {
      const fl = esri.featureLayer({
        url: `${PARCEL_SVC}/${c.id}`, minZoom: 16, fields: ['OBJECTID'], simplifyFactor: 0.35, precision: 6,
        style: () => ({ color: '#ffd84d', weight: 1.2, fill: true, fillOpacity: 0, opacity: .9 }),
      })
      fl.on('click', e => { if (MAP.placing || PROS.drawing) return; showParcel(c.id, e.layer.feature.id ?? e.layer.feature.properties.OBJECTID, e.latlng) })
      return fl
    }))
    MAP.parcels.addTo(MAP.map)
    MAP.prospectLayer = L.layerGroup().addTo(MAP.map)
    MAP.pinsLayer = L.layerGroup(); if (MAP.showPins) MAP.pinsLayer.addTo(MAP.map)
    MAP.coldLayer = L.layerGroup().addTo(MAP.map)
    MAP.propsLayer = L.layerGroup().addTo(MAP.map)
    MAP.map.on('click', e => {
      if (!MAP.placing) return
      if (MAP.map.getZoom() < 16) { toast('Zoom in until you can see the building, then click it'); MAP.map.setView(e.latlng, Math.max(MAP.map.getZoom() + 3, 16)); return }
      finishPlacing(e.latlng)
    })
    MAP.map.on('zoomend', () => paintMapHint())
  }
  const wrap = el('div', { class: 'mapwrap' }, MAP.node)
  const toggle = (label, key, fn) => el('button', { class: 'chip' + (MAP[key] ? ' on' : ''), onclick: e => { MAP[key] = !MAP[key]; e.target.classList.toggle('on'); fn() } }, label)
  wrap.append(el('div', { class: 'mapbar' },
    el('input', { class: 'search', type: 'search', placeholder: 'Filter pins… (owner, address, notes)', value: MAP.q, 'data-keep': 'mapq', oninput: e => { MAP.q = e.target.value; refreshMap() } }),
    toggle('Parcel lines', 'showParcels', () => { MAP.showParcels ? MAP.parcels.addTo(MAP.map) : MAP.parcels.remove(); paintMapHint() }),
    toggle('Prospects', 'showProspects', refreshMap),
    toggle('Cold list', 'showCold', refreshCold),
    toggle('Saved pins', 'showPins', () => { MAP.showPins ? MAP.pinsLayer.addTo(MAP.map) : MAP.pinsLayer.remove() }),
    toggle('Show dead', 'showDead', refreshMap),
    el('button', { class: 'chip' + (PROS.open ? ' on accent' : ' accent'), onclick: () => { PROS.open = !PROS.open; render() } }, 'Prospect an area'),
    el('button', { class: 'chip', onclick: () => fitAll() }, 'Fit all'),
    el('span', { class: 'chip hint', style: 'cursor:default' })))
  if (PROS.open) wrap.append(prospectPanel())
  wrap.append(el('div', { class: 'card legend' },
    el('div', null, el('span', { class: 'sw', style: 'background:var(--a)' }), 'A owner — every 2 weeks'),
    el('div', null, el('span', { class: 'sw', style: 'background:var(--b)' }), 'B owner — monthly'),
    el('div', null, el('span', { class: 'sw', style: 'background:var(--c)' }), 'C owner — quarterly'),
    el('div', null, el('span', { class: 'sw ring' }), 'Active deal (meeting → contract)'),
    el('div', null, el('span', { class: 'sw', style: 'background:#7a7f87;border-radius:3px' }), 'Saved pin (no owner yet)'),
    MAP.showCold ? el('div', null, el('span', { class: 'sw cold' }), 'Cold list — not called yet (green = owner verified)') : null))
  const unplaced = S.props.filter(p => p.lat == null && isLead(p))
  if (unplaced.length && !PROS.open) wrap.append(el('div', { class: 'card unplaced' },
    el('h4', { text: `Not on the map yet (${unplaced.length})` }),
    el('div', { class: 'muted', style: 'font-size:12px', text: LOC.busy ? 'Looking up addresses…' : 'Click one, then click its building on the map.' }),
    unplaced.map(p => el('button', { class: 'btn small', onclick: () => startPlacing(p) }, `${propTitle(p)}${contactById(p.contact_id) ? ' — ' + contactById(p.contact_id).name : ''}`))))
  if (MAP.placing) wrap.append(el('div', { class: 'placing' }, `Click the building for ${MAP.placing.address}`,
    el('button', { class: 'btn small', onclick: () => { MAP.placing = null; render() } }, 'Cancel')))
  return wrap
}
function paintMapHint() {
  const h = document.querySelector('.mapbar .hint'); if (!h || !MAP.map) return
  h.textContent = MAP.showParcels && MAP.map.getZoom() < 16 ? 'Zoom in to see parcel lines' : 'Click a parcel for owner info'
}
const ACTIVE = ['Meeting', 'BOV', 'Listing', 'Under contract']
function refreshMap() {
  if (!MAP.map || !MAP.propsLayer) return
  MAP.propsLayer.clearLayers(); MAP.pinsLayer.clearLayers()
  const q = MAP.q
  for (const p of S.props) {
    if (p.lat == null || p.lng == null) continue
    if (!isLead(p) && !MAP.showProspects) continue
    if (p.stage === 'Dead' && !MAP.showDead) continue
    const c = contactById(p.contact_id)
    if (q && !propMatches(p, q)) continue
    const cls = 'pin-' + (c ? (c.priority || 'c').toLowerCase() : 'x') + (ACTIVE.includes(p.stage) ? ' pin-active' : '') + (p.stage === 'Dead' ? ' pin-dead' : '') + (c && c.priority === 'C' && !ACTIVE.includes(p.stage) ? ' pin-cfade' : '')
    const m = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: cls, iconSize: [18, 18] }), title: p.address, riseOnHover: true })
    m.bindTooltip(c ? `${c.name} — ${p.address}` : p.address, { direction: 'top', offset: [0, -8] })
    m.bindPopup(() => propPopup(p), { maxWidth: 300 })
    m.addTo(MAP.propsLayer)
  }
  for (const p of S.pins) {
    if (p.contact_id && S.props.some(x => x.parcel_id && x.parcel_id === p.parcel_id)) continue
    if (q && ![p.name, p.address, p.owner_name, p.notes].join(' ').toLowerCase().includes(q.toLowerCase())) continue
    const m = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'pin-x', iconSize: [18, 18] }), title: p.name })
    m.bindTooltip(p.name, { direction: 'top', offset: [0, -8] })
    m.bindPopup(() => pinPopup(p), { maxWidth: 300 })
    m.addTo(MAP.pinsLayer)
  }
  paintMapHint()
}
/* Cold-list owners (Prospects tab) as small dots — only when toggled on */
async function refreshCold() {
  if (!MAP.coldLayer) return
  MAP.coldLayer.clearLayers()
  if (!MAP.showCold) { render({ soft: true }); return }
  if (!MAP.cold) {
    const rows = []
    for (let from = 0; ; from += 1000) {
      const { data, error } = await sb.from('prospects').select('id, owner_name, company, property_address, city, status, ownership_check, owner_of_record, lat, lng')
        .not('lat', 'is', null).in('status', ['New', 'Attempted', 'Reached', 'Bad data']).neq('ownership_check', 'Public/institution').range(from, from + 999)
      if (error) { toast(error.message); return }
      rows.push(...data); if (data.length < 1000) break
    }
    MAP.cold = rows
  }
  const byBldg = new Map()
  for (const r of MAP.cold) { const k = r.lat.toFixed(5) + ',' + r.lng.toFixed(5); if (!byBldg.has(k)) byBldg.set(k, []); byBldg.get(k).push(r) }
  for (const rs of byBldg.values()) {
    const ok = rs.some(r => ['Owner match', 'Company match'].includes(r.ownership_check))
    const m = L.circleMarker([rs[0].lat, rs[0].lng], { radius: 6, weight: 2, color: '#fff', fillColor: ok ? '#3fb27f' : '#9aa0a8', fillOpacity: .95 })
    m.bindTooltip(`${rs[0].property_address} — ${rs.length} owner contact${rs.length > 1 ? 's' : ''}`, { direction: 'top' })
    m.bindPopup(() => el('div', { class: 'pop' },
      el('h3', { text: rs[0].property_address + (rs[0].city ? ', ' + rs[0].city : '') }),
      rs[0].owner_of_record ? el('div', { class: 'muted', style: 'font-size:12px', text: 'County owner: ' + rs[0].owner_of_record }) : null,
      el('ul', { class: 'plain' }, rs.map(r => el('li', null, el('a', { href: '#', onclick: e => { e.preventDefault(); openProspect(r.id) }, text: r.owner_name }), r.company ? el('span', { class: 'muted', text: ' · ' + r.company }) : null, ' ', ownTag(r))))), { maxWidth: 320 })
    m.addTo(MAP.coldLayer)
  }
  render({ soft: true })
}
function fitAll() {
  const pts = [...S.props.filter(p => p.lat != null && (MAP.showDead || p.stage !== 'Dead') && (MAP.showProspects || isLead(p))), ...(MAP.showPins ? S.pins : [])].map(x => [x.lat, x.lng])
  if (pts.length) MAP.map.fitBounds(pts, { padding: [60, 60], maxZoom: 16 })
}
function propPopup(p) {
  const c = contactById(p.contact_id), tel = c && telHref(c.phone)
  return el('div', { class: 'pop' },
    el('h3', { text: propTitle(p) }),
    el('div', null, el('span', { class: 'stage-tag s' + STAGES.indexOf(p.stage), text: p.stage }), p.product_type ? ' ' + p.product_type : ''),
    el('dl', null,
      c ? [el('dt', { text: 'Owner' }), el('dd', null, el('span', { class: 'pri mini ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }), ' ', c.name)] : null,
      tel ? [el('dt', { text: 'Phone' }), el('dd', null, el('a', { href: tel, text: c.phone }))] : null,
      p.building_sf ? [el('dt', { text: 'Building' }), el('dd', { text: `${num(p.building_sf)} SF${p.year_built ? ', built ' + p.year_built : ''}` })] : null,
      p.just_value ? [el('dt', { text: 'Just value' }), el('dd', { text: money(p.just_value) })] : null,
      c?.next_follow_up ? [el('dt', { text: 'Next call' }), el('dd', { text: fmt(c.next_follow_up, LONG) })] : null),
    el('div', { class: 'actions' },
      el('button', { class: 'btn small primary', onclick: () => openProperty(p.id) }, 'Property'),
      c ? el('button', { class: 'btn small', onclick: () => openContact(c.id) }, 'Owner / log call') : null,
      el('a', { class: 'btn small', href: mapsHref(addrOf(p)), target: '_blank', rel: 'noopener' }, 'Google Maps')))
}
function pinPopup(p) {
  return el('div', { class: 'pop' },
    el('h3', { text: p.name }),
    el('dl', null,
      el('dt', { text: 'Address' }), el('dd', null, p.address ? el('a', { href: mapsHref(p.address), target: '_blank', rel: 'noopener', text: p.address }) : '—'),
      el('dt', { text: 'Owner' }), el('dd', { text: p.owner_name || '—' }),
      el('dt', { text: 'Parcel' }), el('dd', { text: p.parcel_id || '—' })),
    el('div', { class: 'actions' },
      el('button', { class: 'btn small primary', onclick: () => { MAP.map.closePopup(); openPropertyForm({ address: p.address, lat: p.lat, lng: p.lng, parcel_id: p.parcel_id, owner_of_record: p.owner_name, stage: 'Prospect' }) } }, 'Add to pipeline'),
      el('button', { class: 'btn small', onclick: async () => { const { error } = await sb.from('pins').delete().eq('id', p.id); if (error) toast(error.message); else { MAP.map.closePopup(); await loadTable('pins'); refreshMap() } } }, 'Remove')))
}

/* ---------- Map prospecting ---------- */
const PROS = { open: false, drawing: false, busy: false, types: new Set(['Office', 'Medical office']), minSf: '', results: null, selected: new Set(), msg: '', rect: null }
const PROS_FIELDS = 'OBJECTID,PARCELID,PARNO,SITEADD,SCITY,SZIP,OWNNAME,MAILADD,MCITY,MSTATE,MZIP,PARUSECODE,PARUSEDESC,DORUSECODE,TOT_LVG_AREA,YRBLT_ACT,PARVAL,ASSD_TOT,SALE1_AMT,SALE1_DATE,SALE1_YEAR,ZONING,ACRES,PALINK,PAWEBPAGE,CNTYNAME'
function prospectPanel() {
  const minSf = el('input', { type: 'number', placeholder: 'Any', value: PROS.minSf, oninput: e => { PROS.minSf = e.target.value } })
  const r = PROS.results
  const inCrm = row => S.props.some(p => p.parcel_id && p.parcel_id === row.pf.parcel_id)
  const panel = el('div', { class: 'card prospect' },
    el('div', { class: 'pros-head' }, el('h4', { text: 'Prospect an area' }), el('button', { class: 'btn small ghost', onclick: () => { PROS.open = false; clearProspect(); render() } }, '✕')),
    el('div', { class: 'pros-types' }, PRODUCT_TYPES.filter(t => t !== 'Other').map(t => el('button', { class: 'chip small' + (PROS.types.has(t) ? ' on' : ''), onclick: () => { PROS.types.has(t) ? PROS.types.delete(t) : PROS.types.add(t); render() } }, t))),
    el('label', { class: 'f' }, 'Min building SF', minSf),
    el('div', { class: 'actions' },
      el('button', { class: 'btn small primary', disabled: PROS.busy, onclick: startDraw }, PROS.drawing ? 'Drag on the map…' : 'Draw a box'),
      el('button', { class: 'btn small', disabled: PROS.busy, onclick: () => runProspect(MAP.map.getBounds()) }, 'Search this view')),
    PROS.msg ? el('div', { class: 'muted pros-msg', text: PROS.msg }) : null)
  if (r && r.length) {
    const sel = r.filter(x => PROS.selected.has(x.key))
    const all = el('input', { type: 'checkbox', checked: sel.length === r.length, onchange: e => { PROS.selected = e.target.checked ? new Set(r.map(x => x.key)) : new Set(); render() } })
    panel.append(
      el('div', { class: 'pros-bar' }, el('label', { class: 'chk' }, all, `${r.length} parcels · ${new Set(r.map(x => x.pf.owner_of_record)).size} owners`)),
      el('div', { class: 'actions' },
        el('button', { class: 'btn small primary', disabled: !sel.length, onclick: () => addProspects(sel) }, `Add ${sel.length} to pipeline`),
        el('button', { class: 'btn small', onclick: () => downloadCsv(sel.length ? sel : r) }, `Call list CSV (${sel.length || r.length})`),
        el('button', { class: 'btn small ghost', onclick: () => { clearProspect(); render() } }, 'Clear')),
      el('ul', { class: 'pros-list' }, r.map(x => el('li', { class: PROS.selected.has(x.key) ? 'on' : '' },
        el('input', { type: 'checkbox', checked: PROS.selected.has(x.key), onchange: e => { e.target.checked ? PROS.selected.add(x.key) : PROS.selected.delete(x.key); render({ soft: true }) } }),
        el('div', { class: 'pr-body', onclick: () => { const c = x.center; if (c) { MAP.map.setView([c.lat, c.lng], 18); L.popup({ maxWidth: 320 }).setLatLng([c.lat, c.lng]).setContent(parcelPopup(x.f, c)).openOn(MAP.map) } } },
          el('div', { class: 'pr-addr' }, x.pf._site || '(no site address)', inCrm(x) ? el('span', { class: 'tag Buyer', text: 'In CRM' }) : null),
          el('div', { class: 'pr-owner', text: x.pf.owner_of_record || '—' }),
          el('div', { class: 'pr-sub', text: [x.pf.use_code, x.pf.building_sf ? num(x.pf.building_sf) + ' SF' : null, x.pf.year_built ? 'built ' + x.pf.year_built : null, x.pf.just_value ? moneyShort(x.pf.just_value) : null].filter(Boolean).join(' · ') }),
          x.pf.owner_mailing ? el('div', { class: 'pr-sub', text: 'Mail: ' + x.pf.owner_mailing }) : null)))))
  } else if (r) panel.append(el('div', { class: 'muted', style: 'font-size:13px;margin-top:8px', text: 'No matching parcels here. Try more property types or a bigger area.' }))
  return panel
}
function clearProspect() { PROS.results = null; PROS.selected = new Set(); PROS.msg = ''; MAP.prospectLayer?.clearLayers() }
function startDraw() {
  if (PROS.drawing) return
  PROS.drawing = true; render()
  const map = MAP.map, node = MAP.node
  map.dragging.disable(); map.boxZoom?.disable(); node.classList.add('drawing')
  let start = null, rect = null
  const down = e => { start = map.mouseEventToLatLng(e); rect = L.rectangle([start, start], { color: '#e8b04b', weight: 2, dashArray: '6 4', fillOpacity: .08 }).addTo(MAP.prospectLayer); try { node.setPointerCapture(e.pointerId) } catch { } e.preventDefault() }
  const move = e => { if (start) rect.setBounds(L.latLngBounds(start, map.mouseEventToLatLng(e))) }
  const up = e => {
    node.removeEventListener('pointerdown', down); node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up)
    map.dragging.enable(); map.boxZoom?.enable(); node.classList.remove('drawing'); PROS.drawing = false
    if (!start) { render(); return }
    const b = L.latLngBounds(start, map.mouseEventToLatLng(e))
    if (b.getNorth() - b.getSouth() < 0.0003 && b.getEast() - b.getWest() < 0.0003) { rect.remove(); render(); return }
    runProspect(b, rect)
  }
  node.addEventListener('pointerdown', down); node.addEventListener('pointermove', move); node.addEventListener('pointerup', up)
}
async function runProspect(bounds, rect) {
  const h = bounds.getNorth() - bounds.getSouth(), w = bounds.getEast() - bounds.getWest()
  if (h * w > 0.0016) { PROS.msg = 'That area is too big — zoom in or draw a smaller box (about 2–3 miles across max).'; rect?.remove(); render(); return }
  if (!PROS.types.size) { PROS.msg = 'Pick at least one property type.'; render(); return }
  MAP.prospectLayer.clearLayers(); if (rect) rect.addTo(MAP.prospectLayer)
  PROS.busy = true; PROS.msg = 'Searching county parcel records…'; PROS.results = null; PROS.selected = new Set(); render()
  const env = `${bounds.getWest()},${bounds.getSouth()},${bounds.getEast()},${bounds.getNorth()}`
  const feats = []
  try {
    await Promise.all(COUNTY_LAYERS.map(async c => {
      for (let off = 0, page = 0; page < 8; page++, off += 1000) {
        const { features, more } = await queryLayer(c.id, { geometry: env, geometryType: 'esriGeometryEnvelope', outFields: PROS_FIELDS, maxAllowableOffset: '0.00002', resultOffset: String(off), resultRecordCount: '1000' })
        feats.push(...features)
        if (!more || !features.length) break
      }
    }))
  } catch (e) { PROS.busy = false; PROS.msg = 'Parcel search failed: ' + e.message; render(); return }
  const minSf = Number(PROS.minSf) || 0, seen = new Set(), out = []
  for (const f of feats) {
    const pf = parcelFields(f)
    if (!pf._type || !PROS.types.has(pf._type)) continue
    if (minSf && !(pf.building_sf >= minSf)) continue
    const key = pf.parcel_id || f._layer + ':' + f.attributes.OBJECTID
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ key, f, pf, center: parcelCenter(f) })
  }
  out.sort((a, b) => String(a.pf.owner_of_record).localeCompare(String(b.pf.owner_of_record)))
  for (const x of out) {
    const poly = L.polygon(x.f.geometry.rings.map(r => r.map(([lng, lat]) => [lat, lng])), { color: '#ff8a3d', weight: 2, fillOpacity: .18 })
    poly.bindTooltip(`${x.pf._site} — ${x.pf.owner_of_record || ''}`)
    poly.on('click', e => { L.DomEvent.stopPropagation(e); L.popup({ maxWidth: 320 }).setLatLng(e.latlng).setContent(parcelPopup(x.f, e.latlng)).openOn(MAP.map) })
    poly.addTo(MAP.prospectLayer)
  }
  PROS.busy = false
  PROS.results = out
  PROS.selected = new Set(out.filter(x => !S.props.some(p => p.parcel_id && p.parcel_id === x.pf.parcel_id)).map(x => x.key))
  PROS.msg = feats.length ? `Checked ${feats.length.toLocaleString()} parcels.` : 'No parcels found in that area (outside Sarasota, Manatee, Charlotte, Pinellas and Hillsborough?).'
  render()
}
async function addProspects(rows) {
  const fresh = rows.filter(x => !S.props.some(p => p.parcel_id && p.parcel_id === x.pf.parcel_id))
  if (!fresh.length) { toast('All selected parcels are already in your pipeline'); return }
  const payload = fresh.map(x => { const s = parcelSeed(x.f); delete s.stage_updated_at; return { ...s, stage: 'Prospect', location_note: 'Added from map prospecting', notes: null } })
  const { error } = await sb.from('properties').insert(payload)
  if (error) { toast(error.message); return }
  await loadTable('properties'); PROS.selected = new Set(); render(); toast(`${fresh.length} added to Pipeline → Prospect`)
}
function downloadCsv(rows) {
  const cols = [['Owner', x => x.pf.owner_of_record], ['Mailing address', x => x.f.attributes.MAILADD], ['Mailing city', x => x.f.attributes.MCITY], ['Mailing state', x => x.f.attributes.MSTATE], ['Mailing zip', x => x.f.attributes.MZIP],
    ['Property address', x => x.pf._site], ['Property city', x => x.pf._city], ['Property zip', x => x.pf._zip], ['County', x => x.pf.county], ['Use', x => x.pf.use_code], ['Building SF', x => x.pf.building_sf], ['Year built', x => x.pf.year_built],
    ['Value', x => x.pf.just_value], ['Last sale price', x => x.pf.last_sale_price], ['Last sale date', x => x.pf.last_sale_date], ['Zoning', x => x.pf.zoning], ['Parcel ID', x => x.pf.parcel_id], ['Appraiser link', x => x.pf.pa_link]]
  const q = v => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v }
  const csv = [cols.map(c => c[0]).join(','), ...rows.map(x => cols.map(c => q(c[1](x))).join(','))].join('\n')
  const a = el('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `call-list-${ymd(today())}.csv` })
  document.body.append(a); a.click(); a.remove()
}

/* ---------- Parcel data ---------- */
async function queryLayer(layerId, extra) {
  const params = new URLSearchParams({ where: '1=1', outFields: '*', returnGeometry: 'true', outSR: '4326', f: 'json', inSR: '4326', spatialRel: 'esriSpatialRelIntersects', ...extra })
  const r = await fetch(`${PARCEL_SVC}/${layerId}/query?` + params)
  const j = await r.json()
  if (j.error) throw new Error(j.error.message)
  const county = COUNTY_LAYERS.find(c => c.id === layerId)?.name
  return { features: (j.features || []).map(f => (f._layer = layerId, f._county = county, f)), more: !!j.exceededTransferLimit }
}
async function queryAllCounties(extra) {
  const res = await Promise.allSettled(COUNTY_LAYERS.map(c => queryLayer(c.id, extra)))
  return res.flatMap(r => r.status === 'fulfilled' ? r.value.features : [])
}
const parcelsAtPoint = ll => queryAllCounties({ geometry: `${ll.lng},${ll.lat}`, geometryType: 'esriGeometryPoint' })
const parcelsNear = (ll, d = 0.0007) => queryAllCounties({ geometry: `${ll.lng - d},${ll.lat - d},${ll.lng + d},${ll.lat + d}`, geometryType: 'esriGeometryEnvelope' })
const parcelsById = async (layerId, oid) => (await queryLayer(layerId, { where: 'OBJECTID=' + Number(oid) })).features
function parcelCenter(f) {
  const ring = f.geometry?.rings?.[0]; if (!ring) return null
  let x = 0, y = 0; for (const [a, b] of ring) { x += a; y += b }
  return { lat: y / ring.length, lng: x / ring.length }
}
function dorCode(a) {
  let n = a.DORUSECODE != null ? Number(a.DORUSECODE) : parseInt(a.PARUSECODE || a.DOR4CODE, 10)
  if (isNaN(n)) return null
  if (n > 99) n = Math.floor(n / 100)
  return n
}
function saleDate(s) {
  if (!s) return null
  s = String(s)
  if (/^\d{8}$/.test(s)) return `${s.slice(4, 6)}/${s.slice(0, 4)}`
  if (/^\d{13}$/.test(s)) { const d = new Date(Number(s)); return `${pad(d.getMonth() + 1)}/${d.getFullYear()}` }
  const d = new Date(s); return isNaN(d) ? s : `${pad(d.getMonth() + 1)}/${d.getFullYear()}`
}
function parcelFields(f) {
  const a = f.attributes, code = dorCode(a), use = code != null ? dorInfo(code) : null, c = parcelCenter(f)
  const desc = a.PARUSEDESC ? String(a.PARUSEDESC).trim() : null
  return {
    parcel_id: a.PARCELID || a.PARNO || null,
    building_sf: a.TOT_LVG_AREA || null, lot_sf: a.ACRES ? Math.round(a.ACRES * 43560) : null, year_built: a.YRBLT_ACT || null,
    just_value: a.PARVAL || a.ASSD_TOT || null, last_sale_price: a.SALE1_AMT || null, last_sale_date: saleDate(a.SALE1_DATE) || (a.SALE1_YEAR ? String(a.SALE1_YEAR) : null),
    use_code: code != null ? `${pad(code)} — ${desc || use?.label || ''}`.replace(/ — $/, '') : desc, _type: use?.type || null, _dor: code,
    owner_of_record: a.OWNNAME || a.OWNERNAME || null,
    owner_mailing: [a.MAILADD || a.OWNERADD1, a.MCITY || a.OWNERCITY, a.MSTATE || a.OWNERSTATE, a.MZIP || a.OWNERZIP].filter(Boolean).join(', ') || null,
    zoning: a.ZONING || null, pa_link: a.PALINK || a.PAWEBPAGE || null, county: f._county || a.CNTYNAME || null,
    ...(c ? { lat: c.lat, lng: c.lng } : {}),
    _addr: [a.SITEADD || a.SITUSADD1, a.SCITY].filter(Boolean).join(', '), _site: a.SITEADD || a.SITUSADD1 || '', _city: a.SCITY || null, _zip: a.SZIP || null,
  }
}
const stripPrivate = o => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')))
// Pick the parcel near a point whose situs address matches the street number (and street name when possible)
function pickParcel(features, address) {
  const m = String(address || '').toUpperCase().match(/^\s*(\d+)(?:\s*-\s*\d+)?\s+([A-Z0-9]+)(?:\s+([A-Z0-9]+))?/)
  if (!m) return null
  const [, numStr, w1, w2] = m
  const dirs = new Set(['N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW'])
  const word = dirs.has(w1) && w2 ? w2 : w1
  const site = f => String(f.attributes.SITEADD || f.attributes.SITUSADD1 || '').toUpperCase()
  const cands = features.filter(f => site(f).startsWith(numStr + ' '))
  return cands.find(f => site(f).includes(' ' + word)) || cands[0] || null
}
async function showParcel(layerId, oid, latlng) {
  const pop = L.popup({ maxWidth: 320 }).setLatLng(latlng).setContent('<div class="pop">Loading parcel…</div>').openOn(MAP.map)
  try {
    const [f] = await parcelsById(layerId, oid)
    if (!f) { pop.setContent('Parcel not found.'); return }
    pop.setContent(parcelPopup(f, latlng))
  } catch (e) { pop.setContent('Couldn’t load parcel: ' + esc(e.message)) }
}
function parcelSeed(f) {
  const pf = parcelFields(f)
  return { address: pf._site, city: pf._city, address_query: [pf._site, pf._city, 'FL', pf._zip].filter(Boolean).join(', '), ...stripPrivate(pf), product_type: pf._type, stage: 'Prospect', parcel_checked_at: nowIso() }
}
function parcelPopup(f, latlng) {
  const pf = parcelFields(f)
  const addr = [pf._site, pf._city, 'FL', pf._zip].filter(Boolean).join(', ')
  const existing = S.props.find(p => p.parcel_id && p.parcel_id === pf.parcel_id)
  return el('div', { class: 'pop' },
    el('h3', { text: pf._site || 'Parcel' }),
    el('div', { class: 'muted', text: [pf._city, pf.county && pf.county + ' County'].filter(Boolean).join(' · ') }),
    el('dl', null,
      el('dt', { text: 'Owner' }), el('dd', { text: pf.owner_of_record || '—' }),
      pf.owner_mailing ? [el('dt', { text: 'Mailing' }), el('dd', { text: pf.owner_mailing })] : null,
      el('dt', { text: 'Use' }), el('dd', { text: pf.use_code || '—' }),
      el('dt', { text: 'Zoning' }), el('dd', { text: pf.zoning || '—' }),
      el('dt', { text: 'Building' }), el('dd', { text: pf.building_sf ? `${num(pf.building_sf)} SF${pf.year_built ? ', built ' + pf.year_built : ''}` : '—' }),
      el('dt', { text: 'Lot' }), el('dd', { text: pf.lot_sf ? `${num(pf.lot_sf)} SF` : '—' }),
      el('dt', { text: 'Value' }), el('dd', { text: money(pf.just_value) }),
      el('dt', { text: 'Last sale' }), el('dd', { text: pf.last_sale_price ? `${money(pf.last_sale_price)} (${pf.last_sale_date || '?'})` : '—' }),
      el('dt', { text: 'Parcel ID' }), el('dd', { text: pf.parcel_id || '—' })),
    el('div', { class: 'actions' },
      existing ? el('button', { class: 'btn small primary', onclick: () => openProperty(existing.id) }, 'Open property') :
        el('button', { class: 'btn small primary', onclick: () => { MAP.map.closePopup(); openPropertyForm(parcelSeed(f)) } }, 'Add to pipeline'),
      existing ? null : el('button', { class: 'btn small', onclick: async e => {
        e.target.disabled = true
        const c = parcelCenter(f) || latlng
        const { error } = await sb.from('pins').insert({ name: pf._site || 'Parcel', address: addr, lat: c.lat, lng: c.lng, parcel_id: pf.parcel_id, owner_name: pf.owner_of_record, pin_type: 'prospect' })
        if (error) { toast(error.message); e.target.disabled = false } else { toast('Pin saved'); MAP.map.closePopup(); await loadTable('pins'); refreshMap() }
      } }, 'Save pin'),
      pf.pa_link ? el('a', { class: 'btn small', href: pf.pa_link, target: '_blank', rel: 'noopener' }, 'Appraiser') : null,
      el('a', { class: 'btn small', href: mapsHref(addr), target: '_blank', rel: 'noopener' }, 'Google Maps')))
}
function startPlacing(p) {
  MAP.placing = p
  closeDrawer()
  if (S.tab !== 'map') go('map'); else render()
  if (p.lat != null) requestAnimationFrame(() => MAP.map?.setView([p.lat, p.lng], 18))
}
async function finishPlacing(latlng) {
  const p = MAP.placing; MAP.placing = null
  let patch = { lat: latlng.lat, lng: latlng.lng, location_note: 'Placed by hand on map', updated_at: nowIso() }
  try {
    const [f] = await parcelsAtPoint(latlng)
    if (f) { const pf = parcelFields(f); if (!p.product_type && pf._type) patch.product_type = pf._type; patch = { ...patch, ...stripPrivate(pf), lat: latlng.lat, lng: latlng.lng, parcel_checked_at: nowIso() } }
  } catch { }
  const { error } = await sb.from('properties').update(patch).eq('id', p.id)
  if (error) toast(error.message); else { Object.assign(p, patch); toast(`${p.address} placed`) }
  render()
}

/* ---------- Locate + enrich properties (runs in the background) ---------- */
const LOC = { busy: false, tried: new Set() }
async function geocode(q) {
  const r = await fetch('/api/geocode?' + new URLSearchParams({ q }))
  if (!r.ok) return null
  const j = await r.json()
  return j.lat == null ? null : j
}
async function enrich(p) {
  // p has a rough point; find its parcel and fill in the building facts
  const patch = { parcel_checked_at: nowIso(), updated_at: nowIso() }
  try {
    const feats = await parcelsNear({ lat: p.lat, lng: p.lng })
    const f = pickParcel(feats, p.address_query || p.address) || (p.parcel_id && feats.find(x => (x.attributes.PARCELID || x.attributes.PARNO) === p.parcel_id))
    if (f) {
      const pf = parcelFields(f)
      const always = ['lat', 'lng', 'just_value', 'last_sale_price', 'last_sale_date', 'owner_of_record', 'owner_mailing', 'use_code', 'zoning', 'pa_link', 'county', 'building_sf', 'lot_sf', 'year_built', 'parcel_id']
      for (const [k, v] of Object.entries(stripPrivate(pf))) if (v != null && (p[k] == null || always.includes(k))) patch[k] = v
      if (!p.product_type && pf._type) patch.product_type = pf._type
      patch.location_note = 'Matched to parcel ' + pf.parcel_id + ' (' + pf._addr + ')'
    }
  } catch (e) { console.warn('parcel', p.id, e) }
  return patch
}
async function locateMissing() {
  if (LOC.busy) return
  const todo = S.props.filter(p => !LOC.tried.has(p.id) && (p.lat == null || !p.parcel_checked_at) && /^\s*\d/.test(p.address_query || p.address || ''))
  if (!todo.length) return
  LOC.busy = true
  for (const p of todo) {
    LOC.tried.add(p.id)
    try {
      let patch = {}
      if (p.lat == null) {
        const g = await geocode(addrOf(p))
        if (!g) continue
        patch = { lat: g.lat, lng: g.lng, location_note: `Geocoded (${g.source})${g.approximate ? ' — approximate' : ''}` }
        Object.assign(p, patch)
      }
      Object.assign(patch, await enrich(p))
      const { error } = await sb.from('properties').update(patch).eq('id', p.id)
      if (!error) Object.assign(p, patch)
    } catch (e) { console.warn('locate', p.id, e) }
    if (S.tab === 'map') refreshMap()
    await new Promise(r => setTimeout(r, 400))
  }
  LOC.busy = false
  render({ soft: true })
}

/* ---------- Drawer plumbing ---------- */
const DRAWER = { kind: null, id: null }
function closeDrawer() { DRAWER.kind = null; DRAWER.id = null; document.querySelectorAll('.scrim,.drawer').forEach(n => n.remove()) }
function showDrawer(content) {
  // Re-showing a drawer that's already open (e.g. after tapping VM / No answer) swaps it in place:
  // no slide-in replay, and the same card keeps its scroll position
  const old = document.querySelector('.drawer')
  const key = DRAWER.kind ? DRAWER.kind + ':' + DRAWER.id : 'b:' + (BCTX.id ?? '')
  const keep = old && old.dataset.key === key ? old.scrollTop : 0
  document.querySelectorAll('.scrim,.drawer').forEach(n => n.remove())
  const d = el('aside', { class: 'drawer' + (old ? ' still' : ''), 'data-key': key }, el('button', { class: 'btn small x', onclick: closeDrawer }, 'Close'), content)
  document.body.append(el('div', { class: 'scrim' + (old ? ' still' : ''), onclick: closeDrawer }), d)
  if (keep) d.scrollTop = keep
  return d
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDrawer()
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { const g = document.querySelector('.gsearch input'); if (g) { e.preventDefault(); closeDrawer(); g.focus(); g.select() } }
})
// Call queue: a snapshot of the list Cole opened a card from, so logging an outcome moves straight to the next person
const QUEUE = { ids: [], done: new Set(), day: '' }
function startQueue(ids, id) {
  const T = ymd(today()); if (QUEUE.day !== T) { QUEUE.done = new Set(); QUEUE.day = T }
  QUEUE.ids = [...ids]; DRAWER.kind = 'contact'; DRAWER.id = id; MAP.map?.closePopup(); refreshDrawer(true)
}
function openContact(id) { if (!QUEUE.ids.includes(id)) QUEUE.ids = []; DRAWER.kind = 'contact'; DRAWER.id = id; MAP.map?.closePopup(); refreshDrawer(true) }
const inQueue = id => QUEUE.ids.includes(id)
// Move to the next person in the queue who hasn't been handled yet; returns false when there isn't one
function nextInQueue(fromId, { markDone = true } = {}) {
  if (!inQueue(fromId)) return false
  if (markDone) QUEUE.done.add(fromId)
  const i = QUEUE.ids.indexOf(fromId)
  const rest = [...QUEUE.ids.slice(i + 1), ...QUEUE.ids.slice(0, i)].filter(id => !QUEUE.done.has(id) && contactById(id))
  if (!rest.length) { QUEUE.ids = []; closeDrawer(); toast(markDone ? 'That’s everyone on the list — nice work' : 'No one left on the list'); render({ soft: true }); return true }
  DRAWER.id = rest[0]; refreshDrawer(true); return true
}
function prevInQueue(fromId) {
  const i = QUEUE.ids.indexOf(fromId); if (i <= 0) return
  DRAWER.id = QUEUE.ids[i - 1]; refreshDrawer(true)
}
function queueBar(c) {
  if (!inQueue(c.id)) return null
  const i = QUEUE.ids.indexOf(c.id), left = QUEUE.ids.filter(id => !QUEUE.done.has(id) && id !== c.id).length
  return el('div', { class: 'queuebar' },
    el('span', null, el('b', { text: `Call ${i + 1} of ${QUEUE.ids.length}` }), el('span', { class: 'muted', text: ` · ${left} left after this` })),
    el('span', { class: 'actions', style: 'margin:0;gap:6px' },
      i > 0 ? el('button', { class: 'btn small ghost', onclick: () => prevInQueue(c.id) }, '← Back') : null,
      el('button', { class: 'btn small', title: 'Skip without logging anything', onclick: () => nextInQueue(c.id, { markDone: false }) }, 'Skip →')))
}
function openProperty(id) { DRAWER.kind = 'property'; DRAWER.id = id; MAP.map?.closePopup(); refreshDrawer(true) }
function refreshDrawer(fresh) {
  const obj = DRAWER.kind === 'contact' ? contactById(DRAWER.id) : DRAWER.kind === 'property' ? propById(DRAWER.id) : null
  if (!obj) { if (DRAWER.kind === 'contact' || DRAWER.kind === 'property') closeDrawer(); return }
  const old = document.querySelector('.drawer')
  if (!fresh && old && [...old.querySelectorAll('textarea,input')].some(i => i.dataset.dirty)) return
  const scroll = old ? old.scrollTop : 0
  const d = showDrawer(DRAWER.kind === 'contact' ? contactDetail(obj) : propertyDetail(obj))
  if (!fresh) d.scrollTop = scroll
}
const markDirty = e => { e.target.dataset.dirty = '1' }

// Clicking any contact's phone number: the link dials (Webex/phone) and Call Mode opens and starts listening
// Call Mode on/off: when off, clicking a number just dials (no Call Mode screen, no listening)
const callModeOn = () => { try { return localStorage.getItem('callMode') !== 'off' } catch { return true } }
function openVoiceCheck() {
  const msg = el('p', { class: 'muted', text: 'Put your headset on, click Start, and read this out loud at your normal calling volume:' })
  const line = el('blockquote', { class: 'vc-line', text: '“Hi, this is Cole Rogers with Marcus & Millichap. I’m calling about your building — do you have a quick minute? I put together a strategic analysis of the area.”' })
  const status = el('div', { class: 'vc-status muted', text: voiceLevel() ? 'Voice check already saved — run it again any time.' : 'Not set yet — notes are using an automatic guess.' })
  const micBox = el('div', { class: 'vc-mic' }, el('span', { class: 'muted', text: 'Checking which mic Chrome is using…' }))
  micName().then(name => {
    const headset = /headset|head ?phone|airpods|jabra|plantronics|poly|logitech|bose|sony|usb|wireless|bluetooth|evolve|voyager|blackwire/i.test(name)
    micBox.replaceChildren(el('div', null, el('span', { class: 'muted', text: 'Chrome is listening through: ' }), el('b', { text: name || 'unknown mic' })),
      !headset ? el('div', { class: 'vc-warn', text: 'That doesn’t look like your headset. Call notes use Chrome’s mic, which can be different from the one Webex uses — so it may be hearing the whole room. Fix: click the mic/lock icon at the left of the address bar → Site settings → Microphone → pick your headset, then reload.' }) : null)
  })
  const go = el('button', { class: 'btn primary', onclick: async () => {
    go.disabled = true; status.textContent = 'Listening… keep reading'
    const lvl = await voiceCheck(6000)
    go.disabled = false
    status.textContent = lvl == null ? 'Couldn’t open the mic — allow the microphone for this site.' : lvl === 0 ? 'Didn’t hear you — check your headset is the selected mic, then try again.' : 'Saved. Call notes now keep only speech at your volume.'
  } }, 'Start voice check')
  DRAWER.kind = null
  showDrawer(el('div', { class: 'stack' }, el('h2', { text: 'Voice check' }), micBox, msg, line, el('div', { class: 'actions' }, go), status,
    el('p', { class: 'muted', style: 'font-size:12.5px', text: 'Tips: use a headset with a boom mic, and keep the call audio in your headset (not laptop speakers) — otherwise the other person’s voice reaches your mic too.' })))
}
function toggleCallMode() { const on = !callModeOn(); try { localStorage.setItem('callMode', on ? 'on' : 'off') } catch { } ; toast(on ? 'Call Mode on — clicking a number opens Call Mode and listens' : 'Call Mode off — clicking a number just dials'); render({ soft: true }); if (DRAWER.kind) refreshDrawer(true) }
const openCallMode = c => { setTimeout(() => { openListen(c, { listen: true }); LISTEN.dialedAt = Date.now(); LISTEN.away = false }, 30) }
const callListen = (c, force) => e => { e.stopPropagation(); if (force || callModeOn()) openCallMode(c) }

/* ---------- Logging calls ---------- */
async function logCall(c, { note, talked, priority, next, nextTime, nextNote, meeting, propertyId, phoneStatus, tags, outcome, transcript }) {
  // Tag the call with whoever was on the number picked in "Calling"
  const ph = callingFor(c)
  // Already have a meeting on the books with this contact? Then this is a new time for it, not another meeting
  if (meeting && /^meeting set for /i.test(note || '') && pendingMeeting(c.id)) note = note.replace(/^meeting set for /i, 'Meeting rescheduled to ')
  const row = { contact_id: c.id, talked_on: talked, notes: note, property_id: propertyId || null,
    spoke_with: ph?.person_name || null, phone: ph?.phone || null }
  if (tags && tags.length) row.tags = tags
  if (outcome) row.outcome = outcome
  if (transcript) row.transcript = transcript
  if (talked === ymd(today())) row.called_at = nowIso() // exact time, for best-times-to-call
  const before = { priority: c.priority ?? null, next_follow_up: c.next_follow_up ?? null, next_time: c.next_time ?? null, next_note: c.next_note ?? null, last_contact: c.last_contact ?? null }
  const { data: ins, error: e1 } = await sb.from('conversations').insert(row).select('id').single()
  if (e1) throw e1
  if (ph && phoneStatus && phoneStatus !== ph.status && !(phoneStatus === 'Voicemail' && ph.status === 'Good')) {
    await sb.from('contact_phones').update({ status: phoneStatus }).eq('id', ph.id)
  }
  const patch = { priority, next_follow_up: next || null, next_time: nextTime || null, next_note: nextNote || null, updated_at: nowIso() }
  if (!c.last_contact || c.last_contact <= talked) patch.last_contact = talked
  const { error: e2 } = await sb.from('contacts').update(patch).eq('id', c.id)
  if (e2) throw e2
  pushUndo(`${outcome || String(note || 'call').split(' — ')[0].slice(0, 40)} for ${c.name}`, async () => {
    okq(await sb.from('conversations').delete().eq('id', ins.id))
    okq(await sb.from('contacts').update({ ...before, updated_at: nowIso() }).eq('id', c.id))
    await Promise.all([loadTable('conversations'), loadTable('contacts')])
  })
  // Move this owner's properties along the pipeline
  const bump = propsFor(c.id).filter(p => (propertyId && meeting ? String(p.id) === String(propertyId) && ['Prospect', 'Contacted'].includes(p.stage) : p.stage === 'Prospect' || (meeting && p.stage === 'Contacted')))
  for (const p of bump) await sb.from('properties').update({ stage: meeting ? 'Meeting' : 'Contacted', stage_updated_at: nowIso(), updated_at: nowIso() }).eq('id', p.id)
  await Promise.all([loadTable('conversations'), loadTable('contacts'), loadTable('contact_phones'), bump.length ? loadTable('properties') : null])
  // Just booked (or moved) a meeting → offer the Teams / Outlook invite for them, Anthony and Cole
  if (meeting && next && /^meeting (set|rescheduled)/i.test(note || '') && next >= ymd(today())) setTimeout(() => offerInvite(contactById(c.id) || c, { date: next, time: nextTime, nextNote, propertyId }), 700)
}
/* ---------- Meeting invites (Microsoft Teams / Outlook) ----------
   After a meeting is set, one click opens a ready-to-send invite in Teams (or Outlook for in-person) with the owner and Anthony on it. */
const ANTHONY = { name: 'Anthony Giordano', email: 'anthony.giordano@marcusmillichap.com' }
function meetingWhere(nextNote) { const m = String(nextNote || '').split(' — '); return m.length > 1 ? m.slice(1).join(' — ').trim() : '' }
function inviteTimes(date, time, mins) {
  const start = new Date(`${date}T${time || '10:00'}:00`), end = new Date(start.getTime() + mins * 60000)
  return { start, end }
}
function teamsInviteUrl({ subject, start, end, attendees, body }) {
  const q = new URLSearchParams({ subject, startTime: start.toISOString(), endTime: end.toISOString(), content: body })
  if (attendees.length) q.set('attendees', attendees.join(','))
  return 'https://teams.microsoft.com/l/meeting/new?' + q.toString().replace(/\+/g, '%20')
}
function outlookInviteUrl({ subject, start, end, attendees, body, location }) {
  const q = new URLSearchParams({ path: '/calendar/action/compose', rru: 'addevent', subject, startdt: start.toISOString(), enddt: end.toISOString(), body, location: location || '' })
  if (attendees.length) q.set('to', attendees.join(','))
  return 'https://outlook.office.com/calendar/0/deeplink/compose?' + q.toString().replace(/\+/g, '%20')
}
function offerInvite(c, { date, time, nextNote, propertyId } = {}) {
  if (!c) return
  date = date || c.next_follow_up; time = time || c.next_time; nextNote = nextNote || c.next_note
  const p = (propertyId && propsFor(c.id).find(x => String(x.id) === String(propertyId))) || primaryProp(c)
  const where = meetingWhere(nextNote)
  const virtual = !where || /teams|zoom|virtual|online|video|phone/i.test(where)
  const email = el('input', { type: 'email', value: c.email || '', placeholder: 'their email (needed for the invite)' })
  const withAnthony = el('input', { type: 'checkbox', checked: true })
  const mins = el('select', null, [30, 45, 60].map(m => el('option', { value: m, text: m + ' min', selected: m === (virtual ? 30 : 60) })))
  const kind = el('select', null, el('option', { value: 'teams', text: 'Teams meeting (video link)', selected: virtual }), el('option', { value: 'outlook', text: 'In person (Outlook calendar invite)', selected: !virtual }))
  const loc = el('input', { value: virtual ? '' : where, placeholder: 'Location' })
  const status = el('div', { class: 'muted', style: 'font-size:12.5px' })
  const subject = `${c.name} / Cole Rogers — Marcus & Millichap${p?.address ? ' · ' + p.address : ''}`
  const body = `Hi ${String(c.name).split(/[ &]/)[0]},\n\nCole Rogers & Anthony Giordano\nMarcus & Millichap\n(813) 387-4703`
  const go = async () => {
    const em = email.value.trim()
    if (em && em !== (c.email || '')) { const { error } = await sb.from('contacts').update({ email: em, updated_at: nowIso() }).eq('id', c.id); if (!error) { c.email = em; loadTable('contacts') } }
    const attendees = [em, withAnthony.checked ? ANTHONY.email : null].filter(Boolean)
    const { start, end } = inviteTimes(date, time, +mins.value)
    const url = kind.value === 'teams' ? teamsInviteUrl({ subject, start, end, attendees, body }) : outlookInviteUrl({ subject, start, end, attendees, body, location: loc.value.trim() })
    window.open(url, '_blank', 'noopener')
    status.textContent = kind.value === 'teams' ? 'Opened in Teams — check the details and hit Send.' : 'Opened in Outlook — check the details and hit Send.'
    sb.from('conversations').insert({ contact_id: c.id, talked_on: ymd(today()), notes: `Note: ${kind.value === 'teams' ? 'Teams' : 'Outlook'} invite opened for ${fmt(date, { weekday: 'short', month: 'short', day: 'numeric' })}${time ? ' ' + fmtTime(time) : ''} — to ${attendees.join(', ') || 'no one yet'}` }).then(() => loadTable('conversations'))
  }
  DRAWER.kind = null
  showDrawer(el('div', { class: 'stack' },
    el('h2', { text: 'Send the meeting invite' }),
    el('p', { class: 'muted', text: `${c.name} · ${fmt(date, { weekday: 'long', month: 'long', day: 'numeric' })}${time ? ' at ' + fmtTime(time) : ' (no time set — pick one in the invite)'}${where ? ' · ' + where : ''}` }),
    el('label', { class: 'f' }, 'Invite type', kind),
    el('label', { class: 'f' }, `${c.name}’s email`, email),
    el('label', { class: 'cap-pf', style: 'padding:0' }, withAnthony, el('span', { text: `Invite ${ANTHONY.name} (${ANTHONY.email})` })),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Length', mins), el('label', { class: 'f' }, 'Location (in person)', loc)),
    el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: go }, 'Open invite'), el('button', { class: 'btn ghost', onclick: closeDrawer }, 'Not now')),
    status,
    el('p', { class: 'muted', style: 'font-size:12px', text: 'It opens a ready-to-send invite from your Microsoft account (you’re the organizer) — nothing is sent until you hit Send. Their email is saved to the contact.' })))
}
/* ---------- Undo (⌘Z / Ctrl+Z) ----------
   Every action that changes your data pushes how to reverse it; ⌘Z undoes the most recent one.
   While typing in a box, ⌘Z keeps its normal text-undo. */
const UNDO = []
function pushUndo(label, run) { UNDO.push({ label, run, at: Date.now() }); if (UNDO.length > 30) UNDO.shift() }
async function undoLast() {
  const u = UNDO.pop()
  if (!u) { toast('Nothing to undo'); return }
  try { await u.run(); toast('Undone — ' + u.label) }
  catch (x) { toast('Couldn’t undo: ' + (x.message || x)) }
  KIDX = null; _RM = null
  render({ soft: true })
  if (DRAWER.kind) refreshDrawer(true)
  else if (BCTX.id && document.querySelector('.drawer')) openBuilding(BCTX.id, { back: true })
  if (S.tab === 'prospects') refreshProspects()
}
document.addEventListener('keydown', e => {
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return // normal text undo while typing
  e.preventDefault(); undoLast()
})
const okq = r => { if (r?.error) throw r.error; return r }
// Dial reminder shown wherever Cole makes calls
const pitchTip = () => el('div', { class: 'pitch-tip' }, el('strong', { text: 'On the call: ' }), 'say “a strategic analysis of your building,” not “BOV” or “proposal.”')
function outcomeBar(c, notesField) {
  const T = today(), pri = c.priority || 'C'
  const extra = () => notesField.value.trim()
  const run = async (btn, label, opts) => {
    btn.disabled = true
    try {
      const note = extra() ? `${label} — ${extra()}` : label
      const ph = callingFor(c)
      await logCall(c, { note, talked: ymd(T), priority: opts.priority || pri, next: ymd(opts.next), nextTime: opts.nextTime, nextNote: opts.nextNote, meeting: opts.meeting, propertyId: opts.propertyId, phoneStatus: opts.phoneStatus, outcome: opts.meeting ? 'Meeting set' : label === 'Left voicemail' ? 'Left voicemail' : label })
      toast(`${label} logged${isOtherPerson(c, ph) ? ' for ' + ph.person_name : ''} · next call ${fmt(ymd(opts.next), { weekday: 'short', month: 'short', day: 'numeric' })}`)
      render({ soft: true }); if (!nextInQueue(c.id)) refreshDrawer(true)
    } catch (x) { toast('Couldn’t save: ' + (x.message || x)); btn.disabled = false }
  }
  const meetBox = el('div', { class: 'meetbox hidden' })
  const bar = el('div', { class: 'outcomes' },
    el('button', { class: 'oc', onclick: e => run(e.currentTarget, 'No answer', { next: addBusinessDays(T, 1), nextNote: 'Try again — no answer ' + fmt(ymd(T)) }) }, el('b', { text: 'No answer' }), el('span', { text: 'retry next business day' })),
    el('button', { class: 'oc', onclick: e => run(e.currentTarget, 'Left voicemail', { next: addBusinessDays(T, 2), nextNote: 'Follow up on voicemail from ' + fmt(ymd(T)), phoneStatus: 'Voicemail' }) }, el('b', { text: 'Left VM' }), el('span', { text: 'follow up in 2 business days' })),
    el('button', { class: 'oc', onclick: () => { notesField.focus(); notesField.scrollIntoView({ block: 'center', behavior: 'smooth' }) } }, el('b', { text: 'Talked' }), el('span', { text: 'add notes below' })),
    el('button', { class: 'oc', onclick: e => run(e.currentTarget, 'Not interested', { priority: 'C', next: addCadence(T, 'C'), nextNote: 'Quarterly check-in — see if anything has changed', phoneStatus: 'Good' }) }, el('b', { text: 'Not interested' }), el('span', { text: 'set C, check back in 3 mo' })),
    el('button', { class: 'oc meet', onclick: () => meetBox.classList.toggle('hidden') }, el('b', { text: 'Meeting set' }), el('span', { text: 'pick the date' })))
  const mDate = el('input', { type: 'date', value: ymd(addBusinessDays(T, 2)) })
  const mTime = el('input', { type: 'time', value: '10:00' })
  const mWhere = el('input', { placeholder: 'Where (at the property, Zoom…)' })
  const mAbout = propertyPicker(c.id)
  meetBox.append(el('div', { class: 'row3' }, el('label', { class: 'f' }, 'Date', mDate), el('label', { class: 'f' }, 'Time', mTime), el('label', { class: 'f' }, 'Where', mWhere)),
    propsFor(c.id).length ? el('label', { class: 'f' }, 'Meeting is about', mAbout) : null,
    el('button', { class: 'btn primary small', onclick: e => {
      const t = mTime.value ? new Date('1970-01-01T' + mTime.value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
      const when = `${fmt(mDate.value, { weekday: 'short', month: 'short', day: 'numeric' })}${t ? ' at ' + t : ''}${mWhere.value.trim() ? ' — ' + mWhere.value.trim() : ''}`
      run(e.currentTarget, 'Meeting set for ' + when, { next: parse(mDate.value) || T, nextTime: mTime.value || null, nextNote: 'MEETING ' + when, meeting: true, propertyId: mAbout.value || null, phoneStatus: 'Good' })
    } }, 'Save meeting'))
  return el('div', null, bar, meetBox)
}

/* ---------- Tags ---------- */
// Chips grouped like the tag groups; clicking toggles. `set` is updated in place.
function tagPicker(set, { onchange } = {}) {
  const box = el('div', { class: 'tagpick' })
  const paint = () => {
    const custom = [...set].filter(t => !ALL_TAGS.includes(t))
    box.replaceChildren(...TAG_GROUPS.map(([label, tags]) => el('div', { class: 'tg' }, el('span', { class: 'tgl', text: label }),
      tags.map(t => el('button', { type: 'button', class: 'tchip' + (set.has(t) ? ' on' : ''), onclick: () => { set.has(t) ? set.delete(t) : set.add(t); paint(); onchange?.() } }, t)))),
      el('div', { class: 'tg' }, el('span', { class: 'tgl', text: 'Other' }),
        custom.map(t => el('button', { type: 'button', class: 'tchip on', title: 'Remove', onclick: () => { set.delete(t); paint(); onchange?.() } }, t + ' ×')),
        el('button', { type: 'button', class: 'tchip add', onclick: () => { const t = (prompt('New tag') || '').trim(); if (t) { set.add(t); paint(); onchange?.() } } }, '+ Tag')))
  }
  paint(); box.repaint = paint
  return box
}

/* ---------- Call Mode: dial, listen to Cole's side only, then review & save ---------- */
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
const LISTEN = { rec: null, on: false, c: null, finals: [], interim: '', started: 0, timer: null, node: null }
function stopRec() {
  LISTEN.on = false
  LISTEN.node?.classList.remove('mic-on')
  try { LISTEN.rec?.stop() } catch { }
  LISTEN.rec = null; LISTEN.track = null; if (!PL.on) releaseMic()
  clearInterval(LISTEN.timer); LISTEN.timer = null
}
function closeListen() { stopRec(); LISTEN.node?.remove(); LISTEN.node = null; document.body.classList.remove('listening') }
function openListen(c, { dial = false, listen = false } = {}) {
  closeListen()
  LISTEN.c = c; LISTEN.finals = []; LISTEN.interim = ''; LISTEN.started = 0; LISTEN.timed = false
  const node = el('div', { class: 'listen' })
  LISTEN.node = node; document.body.append(node); document.body.classList.add('listening')
  paintCall(node, c)
  if (dial) LISTEN.dial?.()
  else if (listen) LISTEN.startSoon?.()
}
const elapsed = () => { if (!LISTEN.started) return '0:00'; const s = Math.floor((Date.now() - LISTEN.started) / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}` }
function primaryProp(c) { return propsFor(c.id).find(p => p.stage !== 'Dead') }
function mapLink(p) { const q = [p.address, p.city, 'FL'].filter(Boolean).join(', '); return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) }

function paintCall(node, c) {
  LISTEN.view = 'live'
  const calling = callingFor(c), num = calling?.phone || c.phone, tel = telHref(num), p = primaryProp(c)
  const last = convosFor(c.id).find(v => !isText(v.notes))
  const clock = el('span', { class: 'lclock', text: 'Ready' })
  const said = el('div', { class: 'lsaid' }, el('p', { class: 'lhint', text: 'Your words will show up here as you talk. Repeat back what matters — “so you’d consider selling next year” — and it gets picked up.' }))
  const chips = el('div', { class: 'lchips' })
  const status = el('div', { class: 'lstatus' }, el('i'), el('span', { text: SpeechRec ? 'Mic off' : 'Listening needs Chrome or Edge' }))
  const startBtn = el('button', { class: 'lbtn', disabled: !SpeechRec }, 'Start listening')
  const reviewBtn = el('button', { class: 'lbtn solid' }, 'Hang up & review')

  const refresh = () => {
    const segs = [...LISTEN.finals, LISTEN.interim].filter(Boolean)
    if (segs.length) said.replaceChildren(...LISTEN.finals.map(t => el('p', { text: '“' + t + '”' })), LISTEN.interim ? el('p', { class: 'interim', text: LISTEN.interim }) : '')
    said.scrollTop = said.scrollHeight
    const r = parseCall(segs, { priority: c.priority || 'C' })
    const nextLbl = r.next ? (r.outcome === 'Meeting set' ? 'Meeting ' : 'Next call ') + fmt(ymd(r.next), { weekday: 'short', month: 'short', day: 'numeric' }) + (r.nextTime ? ' ' + fmtTime(r.nextTime) : '') : null
    chips.replaceChildren(...(segs.length ? [r.outcome, ...r.tags, nextLbl].filter(Boolean) : []).map(t => el('span', { text: t })))
  }
  const begin = () => {
    if (!SpeechRec) return
    if (LISTEN.on) { stopRec(); status.className = 'lstatus'; status.lastChild.textContent = 'Paused'; startBtn.textContent = 'Resume listening'; return }
    const rec = new SpeechRec()
    rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true
    rec.onresult = e => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim()
        markPhrase(i)
        if (e.results[i].isFinal) { if (keepResult(e.results[i], LISTEN.finals.at(-1), i)) LISTEN.finals.push(t) } else interim += ' ' + t
      }
      LISTEN.interim = voiceRecent(1500) ? interim.trim() : ''; refresh()
    }
    rec.onerror = e => {
      if (e.error === 'no-speech' || e.error === 'aborted') return
      LISTEN.on = false
      status.className = 'lstatus err'
      status.lastChild.textContent = e.error === 'not-allowed' ? 'Mic blocked — allow the microphone for this site' : 'Mic stopped (' + e.error + ')'
      startBtn.textContent = 'Try again'
    }
    // Chrome ends recognition after a pause; keep it going until Cole hangs up
    rec.onend = () => { if (LISTEN.on && LISTEN.rec === rec) startRec(rec, LISTEN.track) }
    LISTEN.rec = rec; LISTEN.on = true
    node.classList.add('mic-on')
    micTrack().then(track => { if (LISTEN.rec !== rec || !LISTEN.on) return; LISTEN.track = track; startRec(rec, track) })
    if (!LISTEN.started) LISTEN.started = Date.now()
    clearInterval(LISTEN.timer); LISTEN.timer = setInterval(() => { clock.textContent = 'On call · ' + elapsed() }, 1000)
    clock.textContent = 'On call · ' + elapsed()
    status.className = 'lstatus on'; status.lastChild.textContent = 'Listening · your mic only'
    startBtn.textContent = 'Pause'
  }
  startBtn.onclick = begin
  // Dial through Webex (or the phone app), then start listening once the call app has opened
  LISTEN.dial = tel ? () => { LISTEN.dialedAt = Date.now(); LISTEN.away = false; location.href = tel; setTimeout(() => { if (!LISTEN.on) begin() }, 1200) } : null
  LISTEN.review = () => { if (LISTEN.interim) { LISTEN.finals.push(LISTEN.interim); LISTEN.interim = '' } stopRec(); paintReview(node, c) }
  LISTEN.startSoon = () => setTimeout(() => { if (!LISTEN.on && LISTEN.c === c) begin() }, 1200)
  reviewBtn.onclick = () => {
    if (LISTEN.interim) { LISTEN.finals.push(LISTEN.interim); LISTEN.interim = '' }
    stopRec(); paintReview(node, c)
  }

  node.replaceChildren(el('div', { class: 'lwrap dark' },
    el('header', { class: 'lhead' },
      el('div', { class: 'lbrand', text: 'Call Mode' }), status,
      inQueue(c.id) ? el('span', { class: 'lqueue', text: `Call ${QUEUE.ids.indexOf(c.id) + 1} of ${QUEUE.ids.length}` }) : null,
      el('span', { class: 'lsub', text: 'Use a headset so only your voice is picked up' }),
      inQueue(c.id) ? el('button', { class: 'lx', title: 'Skip without logging', onclick: () => { const i = QUEUE.ids.indexOf(c.id); const nx = [...QUEUE.ids.slice(i + 1), ...QUEUE.ids.slice(0, i)].filter(id => !QUEUE.done.has(id)).map(contactById).find(Boolean); if (nx) { DRAWER.id = nx.id; refreshDrawer(true); openListen(nx) } else toast('No one left on the list') } }, 'Skip →') : null,
      el('button', { class: 'lx', onclick: () => { if (!LISTEN.finals.length || confirm('Close without saving this call?')) closeListen() } }, 'Close')),
    el('div', { class: 'lbody' },
      el('section', { class: 'lleft' },
        clock,
        el('div', { class: 'lname' }, el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }), el('h1', { text: c.name })),
        c.company ? el('div', { class: 'lco', text: c.company }) : null,
        p || c.address ? el('a', { class: 'laddr', href: mapLink(p || c), target: '_blank', rel: 'noopener', title: 'Open in Google Maps', text: '📍 ' + [(p || c).address, (p || c).city].filter(Boolean).join(', ') }) : null,
        el('div', { class: 'lfacts' },
          el('span', { text: `${c.priority || 'C'} · ${c.contact_type || 'Seller'}` }),
          last ? el('span', { text: 'Last talked ' + fmt(last.talked_on, { month: 'short', day: 'numeric' }) + ' — notes on the right' }) : el('span', { text: 'First conversation' })),
        el('div', { class: 'ltip', text: 'Say “a strategic analysis of the building,” not BOV or proposal.' }),
        tel ? el('a', { class: 'lcall', href: tel, onclick: () => { LISTEN.dialedAt = Date.now(); LISTEN.away = false; setTimeout(() => { if (!LISTEN.on) begin() }, 1200) } }, el('span', { text: 'Call' }), el('b', { text: num })) : el('div', { class: 'muted', text: 'No phone number on this contact' }),
        el('div', { class: 'lactions' }, startBtn, reviewBtn)),
      el('section', { class: 'lright' },
        el('div', { class: 'lwave', 'aria-hidden': 'true' }, Array.from({ length: 28 }, (_, i) => el('i', { style: `animation-delay:-${(i * .13 % 1.1).toFixed(2)}s` }))),
        contactTalking(c),
        el('div', { class: 'llabel', text: 'What you said' }), said,
        el('div', { class: 'llabel', text: 'Picked up so far' }), chips))))
  refresh()
}

function outcomeNote(outcome, body, when) {
  if (outcome === 'Meeting set') return 'Meeting set for ' + when + (body ? ' — ' + body : '')
  if (outcome === 'Left voicemail') return 'Left voicemail'
  if (outcome === 'No answer') return 'No answer'
  if (outcome === 'Wrong number') return 'Wrong number'
  return outcome + (body ? ' — ' + body : '')
}

function paintReview(node, c) {
  { const st = LISTEN.dialedAt || LISTEN.started; if (st && !LISTEN.timed) { LISTEN.timed = true; logCallTime('call', st, Date.now(), { contact_id: c.id }) } }
  LISTEN.view = 'review'; LISTEN.dialedAt = 0
  const T = today()
  const r = parseCall(LISTEN.finals, { priority: c.priority || 'C' })
  const st = { outcome: r.outcome, tags: new Set(r.tags), noteEdited: false }
  const transcript = LISTEN.finals.join('\n')

  const pri = el('select', null, PRIS.map(p => el('option', { value: p, text: `${priName(p)} — ${CADENCE[p].label}`, selected: (c.priority || 'C') === p })))
  const nextDate = el('input', { type: 'date', value: r.next ? ymd(r.next) : (c.next_follow_up || '') })
  const nextTime = el('input', { type: 'time', value: r.nextTime || '' })
  const mWhere = el('input', { placeholder: 'Where (Teams, coffee, at the property…)' })
  const mAbout = propertyPicker(c.id)
  const note = el('textarea', { rows: 4, oninput: () => { st.noteEdited = true } })
  const keep = el('input', { type: 'checkbox', checked: true })
  const err = el('div', { class: 'err' })
  const meetRow = el('div', { class: 'lmeet' })

  const when = () => {
    const t = nextTime.value ? ' at ' + fmtTime(nextTime.value) : ''
    return `${fmt(nextDate.value, { weekday: 'short', month: 'short', day: 'numeric' })}${t}${mWhere.value.trim() ? ' — ' + mWhere.value.trim() : ''}`
  }
  const writeNote = () => { if (!st.noteEdited) note.value = outcomeNote(st.outcome, r.summary || r.body, when()) }
  const defaultsFor = o => {
    const d = o === 'No answer' ? addBiz(T, 1) : o === 'Left voicemail' ? addBiz(T, 2) : o === 'Not interested' ? addCadence(T, 'C') : o === 'Meeting set' ? (r.outcome === 'Meeting set' && r.next ? r.next : addBiz(T, 2)) : (r.next && r.outcome === o ? r.next : addCadence(T, pri.value))
    if (o !== 'Wrong number') nextDate.value = ymd(d)
    if (o === 'Not interested') pri.value = 'C'
    if (o !== 'Meeting set') nextTime.value = r.outcome === o ? (r.nextTime || '') : ''
  }
  const outBtns = el('div', { class: 'lout' })
  const paintOut = () => {
    outBtns.replaceChildren(...OUTCOMES.map(o => el('button', { type: 'button', class: 'tchip big' + (st.outcome === o ? ' on' : ''), onclick: () => { st.outcome = o; defaultsFor(o); paintOut(); writeNote() } }, o)))
    meetRow.classList.toggle('hidden', st.outcome !== 'Meeting set')
    tagWrap.classList.toggle('hidden', ['No answer', 'Left voicemail', 'Wrong number'].includes(st.outcome))
  }
  const tagWrap = el('div', { class: 'f' }, 'Tags', tagPicker(st.tags))
  ;[nextDate, nextTime, mWhere].forEach(i => i.addEventListener('input', writeNote))
  meetRow.append(el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Where', mWhere), propsFor(c.id).length ? el('label', { class: 'f' }, 'Meeting is about', mAbout) : el('span')))
  paintOut(); writeNote()

  const queueNext = inQueue(c.id) ? (() => { const i = QUEUE.ids.indexOf(c.id); return [...QUEUE.ids.slice(i + 1), ...QUEUE.ids.slice(0, i)].filter(id => !QUEUE.done.has(id)).map(contactById).find(Boolean) })() : null
  const save = el('button', { class: 'lbtn solid wide' }, queueNext ? `Save & next call — ${queueNext.name}` : 'Save call')
  save.onclick = async () => {
    const o = st.outcome
    if (o === 'Meeting set' && !nextDate.value) { err.textContent = 'Pick the meeting date.'; return }
    save.disabled = true; err.textContent = ''
    const tags = ['No answer', 'Left voicemail', 'Wrong number'].includes(o) ? [] : [...st.tags]
    const nextNote = o === 'Meeting set' ? 'MEETING ' + when()
      : o === 'Left voicemail' ? 'Follow up on voicemail from ' + fmt(ymd(T))
      : o === 'No answer' ? 'Try again — no answer ' + fmt(ymd(T))
      : o === 'Not interested' ? 'Quarterly check-in — see if anything has changed'
      : o === 'Wrong number' ? (c.next_note || 'Find a good number')
      : tags.includes('Wants analysis') ? 'Send the strategic analysis, then follow up' : 'Follow up'
    try {
      await logCall(c, {
        note: note.value.trim() || outcomeNote(o, '', when()), talked: ymd(T), priority: pri.value,
        next: o === 'Wrong number' ? c.next_follow_up : nextDate.value, nextTime: nextTime.value || null, nextNote,
        meeting: o === 'Meeting set', propertyId: o === 'Meeting set' ? (mAbout.value || null) : null,
        phoneStatus: o === 'Left voicemail' ? 'Voicemail' : o === 'Wrong number' ? 'Wrong number' : o === 'No answer' ? null : 'Good',
        tags, outcome: o, transcript: keep.checked && transcript && !['Left voicemail', 'No answer', 'Wrong number'].includes(o) ? transcript : null })
      toast(`${o} saved for ${c.name}` + (o !== 'Wrong number' && nextDate.value ? ' · next ' + fmt(nextDate.value, { weekday: 'short', month: 'short', day: 'numeric' }) : ''))
      render({ soft: true })
      if (queueNext) { QUEUE.done.add(c.id); DRAWER.id = queueNext.id; refreshDrawer(true); openListen(queueNext, { dial: true }) }
      else { closeListen(); if (DRAWER.kind === 'contact') refreshDrawer(true) }
    } catch (x) { err.textContent = 'Couldn’t save: ' + (x.message || x); save.disabled = false }
  }

  node.replaceChildren(el('div', { class: 'lwrap light' },
    el('header', { class: 'lhead' },
      el('div', { class: 'lbrand', text: 'Call Mode' }),
      el('span', { class: 'lsub', text: `Call ended${LISTEN.started ? ' · ' + elapsed() : ''} · check it, change anything, save` }),
      el('button', { class: 'lx', onclick: () => paintCall(node, c) }, '← Back to call'),
      el('button', { class: 'lx', onclick: () => { if (confirm('Close without saving this call?')) closeListen() } }, 'Close')),
    el('div', { class: 'lbody' },
      el('section', { class: 'lleft review' },
        el('div', { class: 'lname' }, el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }), el('h1', { text: c.name })),
        el('div', { class: 'f' }, 'Outcome', outBtns),
        meetRow,
        tagWrap),
      el('section', { class: 'lright review-side' },
        el('label', { class: 'f' }, 'Note', note),
        el('div', { class: 'row3' }, el('label', { class: 'f' }, 'Priority', pri), el('label', { class: 'f' }, 'Next date', nextDate), el('label', { class: 'f' }, 'Time (blank = call block)', nextTime)),
        err,
        el('div', { class: 'lactions' }, save),
        el('div', { class: 'llabel', style: 'margin-top:6px', text: 'What you said' }),
        LISTEN.finals.length ? el('div', { class: 'lsaid small' }, LISTEN.finals.map(t => el('p', { text: '“' + t + '”' }))) : el('p', { class: 'lhint', text: 'Nothing was picked up — pick the outcome yourself.' }),
        el('label', { class: 'lkeep' }, keep, ' Keep what I said with this conversation (text only, no audio)')))))
}

// Which building a meeting is about (shown when the contact has any properties)
function propertyPicker(cid, selected) {
  const props = propsFor(cid).filter(p => p.stage !== 'Dead')
  const sel = el('select', null, el('option', { value: '', text: props.length ? '— Not about a specific building —' : '— No buildings on this contact —' }),
    props.map((p, i) => el('option', { value: p.id, text: [p.name, p.address, p.city].filter(Boolean).join(', '), selected: selected ? String(selected) === String(p.id) : i === 0 })))
  return sel
}
const propLabel = id => { const p = propById(Number(id)) || S.props.find(x => String(x.id) === String(id)); return p ? [p.name, p.address].filter(Boolean).join(' — ') : null }

/* ---------- Contact drawer ---------- */
function contactDetail(c) {
  const calling = callingFor(c), callNum = calling?.phone || c.phone
  const tel = telHref(callNum), all = convosFor(c.id), hist = all.filter(v => !isText(v.notes)), texts = all.filter(v => isText(v.notes)), props = propsFor(c.id)
  const talked = el('input', { type: 'date', value: ymd(today()), oninput: markDirty })
  const notes = el('textarea', { rows: 4, placeholder: 'What did you talk about?', oninput: markDirty })
  const pri = priSelect(c)
  const nextDate = el('input', { type: 'date', value: ymd(addCadence(today(), c.priority || 'C')), oninput: markDirty })
  const recalc = () => { nextDate.value = ymd(addCadence(parse(talked.value) || today(), pri.value)) }
  pri.addEventListener('change', recalc); talked.addEventListener('change', recalc)
  const nextStep = el('input', { type: 'text', placeholder: 'What to do on that call', oninput: markDirty })
  const nextTime = el('input', { type: 'time', oninput: markDirty })
  const logErr = el('div', { class: 'err' })
  const manualTags = new Set()
  const tagBox = tagPicker(manualTags)
  const save = el('button', { class: 'btn primary' }, 'Save conversation')
  save.onclick = async () => {
    if (!notes.value.trim()) { logErr.textContent = 'Add a note about the conversation.'; return }
    save.disabled = true; logErr.textContent = ''
    try {
      await logCall(c, { note: notes.value.trim(), talked: talked.value, priority: pri.value, next: nextDate.value, nextTime: nextTime.value, nextNote: nextStep.value.trim(), phoneStatus: 'Good', tags: [...manualTags], outcome: 'Spoke' })
      toast('Conversation saved'); render({ soft: true }); if (!nextInQueue(c.id)) refreshDrawer(true)
    } catch (x) { logErr.textContent = 'Couldn’t save: ' + (x.message || x); save.disabled = false }
  }
  return el('div', null,
    queueBar(c),
    el('div', { class: 'dhead' }, el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }), el('h2', { text: c.name })),
    el('div', { class: 'actions', style: 'margin-top:8px' },
      c.contact_type ? el('span', { class: 'tag ' + c.contact_type, text: c.contact_type }) : null,
      el('span', { class: 'muted', style: 'font-size:13px', text: (CADENCE[c.priority] || CADENCE.C).label + ' follow-up' }),
      tel ? el('a', { class: 'btn small primary', style: 'margin-left:auto', title: callModeOn() ? 'Dials and opens Call Mode, which listens to your side' : 'Just dials (Call Mode is off)', href: tel, onclick: callListen(c) }, 'Call ' + (isOtherPerson(c, calling) ? calling.person_name.split(' ')[0] + ' · ' : '') + callNum) : null,
      tel && !callModeOn() ? el('a', { class: 'btn small', title: 'Dial and open Call Mode for this one call', href: tel, onclick: callListen(c, true) }, 'Call Mode') : null,
      smsHref(callNum) ? el('a', { class: 'btn small', href: smsHref(callNum) }, 'Text') : null),
    el('div', { class: 'nextcall' }, el('span', { class: 'muted', text: 'Next call' }), el('b', { text: fmt(c.next_follow_up, LONG) + (c.next_follow_up ? ' · ' + (c.next_time ? fmtTime(c.next_time) : 'first call block') : '') }), c.next_note ? el('div', { text: c.next_note }) : null),
    phonesSection(c),
    el('div', { class: 'section-title', text: 'How did the call go?' }),
    pitchTip(),
    outcomeBar(c, notes),
    el('button', { class: 'btn small primary', style: 'margin-top:10px', onclick: () => openMeetingForm({ contactId: c.id }) }, 'Log meeting notes'),
    milestoneBar(c),
    holidayButton(c),
    el('div', { class: 'section-title', text: `Properties (${props.length})` }),
    props.length ? el('div', { class: 'card' }, el('ul', { class: 'list' }, props.map(propRow))) : null,
    el('button', { class: 'btn small', style: 'margin-top:8px', onclick: () => openPropertyForm({ contact_id: c.id, city: c.city, stage: 'Contacted' }) }, '+ Add a property'),
    coOwnersSection(c),
    S.buyers.filter(b => b.contact_id === c.id).map(buyerPropsSection),
    (() => { const mp = props.find(x => x.lat != null && x.stage !== 'Dead'); return mp ? nearbySection(mp) : null })(),
    docsSection(c, 'contacts'),
    el('dl', { class: 'facts' },
      c.email ? [el('dt', { text: 'Email' }), el('dd', null, el('a', { href: 'mailto:' + c.email, text: c.email }))] : null,
      c.company ? [el('dt', { text: 'Company' }), el('dd', { text: c.company })] : null,
      el('dt', { text: 'Last talked' }), el('dd', { text: fmt(c.last_contact, LONG) }),
      el('dt', { text: 'About' }), el('dd', { style: 'white-space:pre-wrap', text: c.notes || '—' })),
    (() => {
      const convBox = el('div', { class: 'stack' + (S.logMode === 'note' ? ' hidden' : '') },
        el('label', { class: 'f' }, 'Date you talked', talked),
        el('label', { class: 'f' }, 'Notes', notes),
        el('div', { class: 'f' }, 'Tags — how it went', tagBox),
        el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Priority', pri), el('label', { class: 'f' }, 'Next call', nextDate)),
        el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Next step', nextStep), el('label', { class: 'f' }, 'Time (blank = first call block)', nextTime)),
        logErr, el('div', { class: 'actions' }, save))
      const noteBox = noteForm(c, { hidden: S.logMode !== 'note' })
      const chipC = el('button', { class: 'chip' + (S.logMode !== 'note' ? ' on' : '') }, 'Log a conversation')
      const chipN = el('button', { class: 'chip' + (S.logMode === 'note' ? ' on' : '') }, 'Add a note (didn’t talk)')
      const pick = m => { S.logMode = m; chipC.classList.toggle('on', m !== 'note'); chipN.classList.toggle('on', m === 'note'); convBox.classList.toggle('hidden', m === 'note'); noteBox.classList.toggle('hidden', m !== 'note') }
      chipC.onclick = () => pick('conv'); chipN.onclick = () => pick('note')
      return el('div', { class: 'box stack' }, el('div', { class: 'filters', style: 'margin:0' }, chipC, chipN), convBox, noteBox)
    })(),
    textSection(c, texts),
    el('h4', { text: `Conversation history (${hist.length})` }),
    hist.length ? el('ul', { class: 'timeline' }, hist.map(v => el('li', { class: isNote(v.notes) ? 'note' : null }, el('div', { class: 'date' }, fmt(v.talked_on, LONG), isNote(v.notes) ? el('span', { class: 'notetag', text: 'Note' }) : null, v.property_id && propLabel(v.property_id) ? el('span', { class: 'notetag', text: '🏢 ' + propLabel(v.property_id) }) : null,
        v.spoke_with && v.spoke_with.trim().toLowerCase() !== String(c.name).trim().toLowerCase() ? el('span', { class: 'notetag who', title: v.phone || '', text: '📞 ' + v.spoke_with }) : null), el('div', { class: 'txt', text: isNote(v.notes) ? noteBody(v.notes) : v.notes }),
        v.tags && v.tags.length ? el('div', { class: 'convtags' }, v.tags.map(t => el('span', { class: 'ctag', text: t }))) : null,
        ['mheld', 'mset'].includes(convKind(v.notes)) ? el('button', { class: 'btn small ghost second-btn' + ((v.tags || []).includes(SECOND) ? ' on' : ''), title: 'Count this meeting as a 2nd meeting', onclick: e => toggleSecond(v, e.currentTarget) }, (v.tags || []).includes(SECOND) ? '2nd meeting ✓' : 'Tag as 2nd meeting') : null,
        v.transcript ? el('details', { class: 'transcript' }, el('summary', { text: 'What you said' }), el('div', { text: v.transcript })) : null)))
      : el('p', { class: 'muted', text: 'No conversations logged yet.' }),
    el('div', { class: 'actions', style: 'margin-top:20px' }, el('button', { class: 'btn', onclick: () => openContactForm(c) }, 'Edit contact'),
      /^meeting/i.test(c.next_note || '') && c.next_follow_up >= ymd(today()) ? el('button', { class: 'btn primary', onclick: () => offerInvite(c) }, 'Send meeting invite (Teams)') : null,
      el('button', { class: 'btn danger', style: 'margin-left:auto', onclick: e => deleteContact(c, e.currentTarget) }, 'Delete contact')))
}

/* ---------- Texts (logged as conversations starting "Text sent:" / "Text received:") ---------- */
function textSection(c, texts) {
  const box = el('textarea', { rows: 2, placeholder: 'Paste or type the text…', oninput: markDirty })
  const day = el('input', { type: 'date', value: ymd(today()) })
  const err = el('div', { class: 'err' })
  const save = async (btn, dir) => {
    const t = box.value.trim(); if (!t) { err.textContent = 'Type the text first.'; return }
    btn.disabled = true; err.textContent = ''
    try {
      const { error } = await sb.from('conversations').insert({ contact_id: c.id, talked_on: day.value || ymd(today()), notes: `Text ${dir}: ${t}` })
      if (error) throw error
      if (dir === 'received' && (!c.last_contact || c.last_contact < day.value)) await sb.from('contacts').update({ last_contact: day.value, updated_at: nowIso() }).eq('id', c.id)
      await Promise.all([loadTable('conversations'), loadTable('contacts')])
      box.dataset.dirty = ''; toast(dir === 'sent' ? 'Text logged' : 'Reply logged'); render({ soft: true }); refreshDrawer(true)
    } catch (x) { err.textContent = 'Couldn’t save: ' + (x.message || x); btn.disabled = false }
  }
  const sms = smsHref(c.phone)
  const thread = [...texts].sort((a, b) => String(a.talked_on).localeCompare(String(b.talked_on)) || a.id - b.id)
  return el('div', { class: 'box stack texts' },
    el('h4', { text: `Texts (${texts.length})` }),
    thread.length ? el('div', { class: 'sms-thread' }, thread.map(v => {
      const inbound = /^text received/i.test(v.notes)
      return el('div', { class: 'sms ' + (inbound ? 'in' : 'out') },
        el('div', { class: 'sms-meta', text: (inbound ? (c.name.split(' ')[0]) : 'You') + ' · ' + fmt(v.talked_on, { month: 'short', day: 'numeric' }) }),
        el('div', { text: String(v.notes).replace(/^text (sent|received):\s*/i, '') }))
    })) : el('p', { class: 'muted', text: 'No texts logged yet.' }),
    box,
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary small', onclick: e => save(e.currentTarget, 'sent') }, 'Log text I sent'),
      el('button', { class: 'btn small', onclick: e => save(e.currentTarget, 'received') }, 'Log their reply'),
      sms ? el('a', { class: 'btn small ghost', href: sms, onclick: () => { if (box.value.trim()) navigator.clipboard?.writeText(box.value.trim()).catch(() => {}) } }, 'Open Messages') : null,
      el('label', { class: 'f', style: 'margin-left:auto;max-width:150px' }, 'Date', day)),
    err)
}

/* ---------- Property drawer ---------- */
function propertyDetail(p) {
  const c = contactById(p.contact_id)
  const stageSel = el('select', { class: 'stage-big', onchange: e => setStage(p, e.target.value) }, STAGES.map(s => el('option', { value: s, text: s, selected: s === p.stage })))
  const ppsf = (p.asking_price || p.est_value) && p.building_sf ? Math.round(Number(p.asking_price || p.est_value) / Number(p.building_sf)) : null
  const refresh = el('button', { class: 'btn small', onclick: async () => {
    if (p.lat == null) { toast('Place it on the map first'); return }
    refresh.disabled = true; refresh.textContent = 'Checking parcel…'
    const patch = await enrich({ ...p, parcel_checked_at: null })
    const { error } = await sb.from('properties').update(patch).eq('id', p.id)
    if (error) toast(error.message); else { Object.assign(p, patch); toast(patch.parcel_id ? 'Parcel data updated' : 'No matching parcel found — try Move pin') }
    render({ soft: true }); refreshDrawer(true)
  } }, 'Refresh parcel data')
  return el('div', null,
    el('div', { class: 'dhead' }, el('h2', { text: propTitle(p) })),
    el('div', { class: 'muted', text: [p.city, p.product_type].filter(Boolean).join(' · ') }),
    el('div', { class: 'stagebar' }, el('span', { class: 'muted', text: 'Stage' }), stageSel,
      el('span', { class: 'muted', style: 'font-size:12px', text: 'since ' + fmt(p.stage_updated_at?.slice(0, 10)) })),
    el('div', { class: 'stepper' }, STAGES.slice(0, 7).map((s, i) => el('span', { class: 'step' + (STAGES.indexOf(p.stage) >= i && p.stage !== 'Dead' ? ' done' : '') + (p.stage === s ? ' cur' : ''), title: s, onclick: () => setStage(p, s) }, s))),
    c ? el('div', { class: 'card owner', onclick: () => openContact(c.id) },
      el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }),
      el('div', { class: 'who' }, el('div', { class: 'name', text: c.name }), el('div', { class: 'sub', text: c.next_follow_up ? `Next call ${fmt(c.next_follow_up, LONG)}${c.next_note ? ' — ' + c.next_note : ''}` : 'No call scheduled' })),
      c.phone ? el('a', { class: 'tel', href: telHref(c.phone), onclick: callListen(c), text: c.phone }) : null)
      : el('p', { class: 'muted', text: 'No owner contact linked yet. Edit the property to link one.' }),
    el('dl', { class: 'facts' },
      el('dt', { text: 'Address' }), el('dd', null, el('a', { href: mapsHref(addrOf(p)), target: '_blank', rel: 'noopener', text: addrOf(p) })),
      el('dt', { text: 'Building' }), el('dd', { text: p.building_sf ? num(p.building_sf) + ' SF' : '—' }),
      el('dt', { text: 'Lot' }), el('dd', { text: p.lot_sf ? `${num(p.lot_sf)} SF (${(p.lot_sf / 43560).toFixed(2)} ac)` : '—' }),
      el('dt', { text: 'Year built' }), el('dd', { text: p.year_built || '—' }),
      el('dt', { text: 'Use' }), el('dd', { text: p.use_code || '—' }),
      el('dt', { text: 'Zoning' }), el('dd', { text: p.zoning || '—' }),
      el('dt', { text: 'Just value' }), el('dd', { text: money(p.just_value) }),
      el('dt', { text: 'Last sale' }), el('dd', { text: p.last_sale_price ? `${money(p.last_sale_price)} (${p.last_sale_date || '?'})` : '—' }),
      el('dt', { text: 'Asking' }), el('dd', { text: money(p.asking_price) }),
      el('dt', { text: 'Your value' }), el('dd', { text: p.est_value ? money(p.est_value) + (ppsf ? ` (~$${ppsf}/SF)` : '') : '—' }),
      el('dt', { text: 'Owner of record' }), el('dd', { text: p.owner_of_record || '—' }),
      p.owner_mailing ? [el('dt', { text: 'Mailing' }), el('dd', { text: p.owner_mailing })] : null,
      el('dt', { text: 'Parcel ID' }), el('dd', { text: p.parcel_id || '—' }),
      el('dt', { text: 'Appraiser' }), el('dd', null, paButton(p) || el('span', { class: 'muted', text: 'Add the county or parcel ID to link it' })),
      el('dt', { text: 'Notes' }), el('dd', { style: 'white-space:pre-wrap', text: p.notes || '—' })),
    p.parcel_checked_at && !p.parcel_id ? el('p', { class: 'muted', style: 'font-size:13px', text: 'Couldn’t match this address to a parcel automatically. Use “Move pin” to click the right building, and the facts fill in.' }) : null,
    buyerMatchSection(p),
    nearbySection(p),
    docsSection(p, 'properties', paLinkFor(p)?.exact ? [{ title: 'Property appraiser record', url: paLinkFor(p).url, auto: true }] : []),
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', onclick: () => openPropertyForm(p) }, 'Edit'),
      p.lat != null ? el('button', { class: 'btn', onclick: () => { closeDrawer(); go('map'); MAP.map.setView([p.lat, p.lng], 18) } }, 'Show on map') : null,
      el('button', { class: 'btn', onclick: () => startPlacing(p) }, p.lat != null ? 'Move pin' : 'Place on map'),
      refresh))
}

/* ---------- Shared drawer sections ---------- */
const NEARBY = new Map() // property id -> { status, rows, error }
const distMi = (a, b) => Math.hypot((a.lat - b.lat) * 69, (a.lng - b.lng) * 69 * Math.cos(a.lat * Math.PI / 180))
function nearbySection(p) {
  if (p.lat == null) return null
  const box = el('div', { class: 'card nearby' })
  const paint = () => {
    const st = NEARBY.get(p.id)
    if (!st || st.status === 'loading') { box.replaceChildren(el('div', { class: 'empty', text: 'Finding office & medical owners nearby…' })); return }
    if (st.status === 'error') { box.replaceChildren(el('div', { class: 'empty', text: 'Couldn’t load nearby parcels: ' + st.error })); return }
    const rows = st.rows.filter(x => !S.props.some(q => q.parcel_id && q.parcel_id === x.pf.parcel_id))
    if (!rows.length) { box.replaceChildren(el('div', { class: 'empty', text: 'No other office or medical buildings within about half a mile.' })); return }
    box.replaceChildren(el('ul', { class: 'list' }, rows.slice(0, 10).map(x => el('li', { class: 'item nb' },
      el('div', { class: 'who' },
        el('div', { class: 'name' }, x.pf._site || 'Parcel', el('span', { class: 'muted', style: 'font-weight:400;font-size:12px', text: x.dist.toFixed(2) + ' mi' })),
        el('div', { class: 'sub', text: [x.pf.owner_of_record, x.pf._type, x.pf.building_sf ? num(x.pf.building_sf) + ' SF' : null, x.pf.year_built ? 'built ' + x.pf.year_built : null].filter(Boolean).join(' · ') })),
      el('div', { class: 'nb-actions' },
        el('button', { class: 'btn small', title: 'Show on map', onclick: () => { closeDrawer(); go('map'); requestAnimationFrame(() => { MAP.map.setView([x.center.lat, x.center.lng], 18); L.popup({ maxWidth: 320 }).setLatLng([x.center.lat, x.center.lng]).setContent(parcelPopup(x.f, x.center)).openOn(MAP.map) }) } }, 'Map'),
        el('button', { class: 'btn small primary', onclick: async e => { e.target.disabled = true; await addProspects([x]); paint() } }, '+ Prospect'))))))
  }
  if (!NEARBY.has(p.id)) {
    NEARBY.set(p.id, { status: 'loading' })
    const d = 0.008, env = `${p.lng - d},${p.lat - d},${p.lng + d},${p.lat + d}`
    Promise.all(COUNTY_LAYERS.map(c => queryLayer(c.id, { geometry: env, geometryType: 'esriGeometryEnvelope', outFields: PROS_FIELDS, maxAllowableOffset: '0.00002', resultRecordCount: '1000' }).then(r => r.features).catch(() => [])))
      .then(lists => {
        const seen = new Set(), rows = []
        for (const f of lists.flat()) {
          const pf = parcelFields(f)
          if (!['Office', 'Medical office'].includes(pf._type)) continue
          if (pf.parcel_id && (seen.has(pf.parcel_id) || pf.parcel_id === p.parcel_id)) continue
          seen.add(pf.parcel_id)
          const center = parcelCenter(f); if (!center) continue
          const dist = distMi(p, center); if (dist > 0.5 || dist < 0.005) continue
          rows.push({ key: pf.parcel_id || f._layer + ':' + f.attributes.OBJECTID, f, pf, center, dist })
        }
        rows.sort((a, b) => a.dist - b.dist)
        NEARBY.set(p.id, { status: 'ok', rows })
      })
      .catch(e => NEARBY.set(p.id, { status: 'error', error: e.message }))
      .finally(() => { if (box.isConnected) paint() })
  }
  paint()
  return el('div', null, el('div', { class: 'section-title', text: 'Nearby office & medical owners' }), box)
}
function buyerMatchSection(p) {
  const ms = matchesForProp(p)
  return el('div', null,
    el('div', { class: 'section-title', text: `Buyer matches (${ms.length})` }),
    ms.length ? el('div', { class: 'card' }, el('ul', { class: 'list' }, ms.map(({ b, m }) => {
      const c = contactById(b.contact_id)
      return el('li', { class: 'item', onclick: () => c ? openContact(c.id) : openBuyerForm(b) },
        el('span', { class: 'match-dot ' + m.level }),
        el('div', { class: 'who' },
          el('div', { class: 'name' }, b.name, el('span', { class: 'muted', style: 'font-weight:400;font-size:12px', text: m.level === 'match' ? 'fits' : 'possible fit' }), /^ON HOLD/i.test(b.notes || '') ? el('span', { class: 'tag', text: 'On hold — don’t pitch yet' }) : null),
          el('div', { class: 'sub', text: [buyerCriteria(b), m.unknown.length ? 'unknown: ' + m.unknown.join(', ') : null].filter(Boolean).join(' · ') })),
        (c?.phone || b.phone) ? el('a', { class: 'tel', href: telHref(c?.phone || b.phone), onclick: c ? callListen(c) : e => e.stopPropagation(), text: c?.phone || b.phone }) : null)
    }))) : el('p', { class: 'muted', style: 'font-size:13px;margin:0', text: 'No buyer on your list fits this one yet.' }))
}
const buyerCriteria = b => [(b.markets || []).join('/'), (b.product_types || []).join('/'), sfRange(b), priceRange(b)].filter(Boolean).join(' · ')
function buyerPropsSection(b) {
  const ms = matchesForBuyer(b)
  return el('div', null,
    el('div', { class: 'section-title', text: `Properties that fit ${b.name.split(' ')[0]} (${ms.length})` }),
    ms.length ? el('div', { class: 'card' }, el('ul', { class: 'list' }, ms.map(({ p, m }) => {
      const li = propRow(p)
      li.querySelector('.name')?.prepend(el('span', { class: 'match-dot ' + m.level, title: m.level === 'match' ? 'fits' : 'possible fit — unknown ' + m.unknown.join(', ') }))
      return li
    }))) : el('p', { class: 'muted', style: 'font-size:13px;margin:0', text: 'Nothing in your pipeline fits these criteria yet.' }))
}
function docsSection(obj, table, extras = []) {
  const docs = [...extras, ...(Array.isArray(obj.documents) ? obj.documents : [])]
  const title = el('input', { placeholder: 'Title (e.g. BOV, rent roll)', oninput: markDirty })
  const url = el('input', { type: 'url', placeholder: 'Paste a link (Drive, Docs, Dropbox…)', oninput: markDirty })
  const save = async list => {
    const { error } = await sb.from(table).update({ documents: list, updated_at: nowIso() }).eq('id', obj.id)
    if (error) { toast(error.message); return }
    obj.documents = list; await loadTable(table); refreshDrawer(true)
  }
  const add = el('button', { class: 'btn small', onclick: async () => {
    let u = url.value.trim(); if (!u) { url.focus(); return }
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u
    let t = title.value.trim()
    if (!t) { try { const h = new URL(u).hostname; t = /docs\.google/.test(h) ? 'Google Doc' : /drive\.google/.test(h) ? 'Drive folder' : h.replace(/^www\./, '') } catch { t = 'Link' } }
    await save([...(obj.documents || []), { title: t, url: u, added: ymd(today()) }]); toast('Document added')
  } }, 'Add link')
  return el('div', null,
    el('div', { class: 'section-title', text: `Documents (${docs.length})` }),
    docs.length ? el('ul', { class: 'docs' }, docs.map((d, i) => el('li', null,
      el('span', { class: 'doc-ic', text: /drive\.google\.com\/drive\/folders/.test(d.url) ? '📁' : /docs\.google/.test(d.url) ? '📄' : '🔗' }),
      el('a', { href: d.url, target: '_blank', rel: 'noopener', text: d.title || d.url }),
      d.added ? el('span', { class: 'muted', text: fmt(d.added) }) : null,
      d.auto ? null : el('button', { class: 'btn small ghost', title: 'Remove', onclick: () => save((obj.documents || []).filter((_, j) => j !== i - extras.length)) }, '✕')))) : null,
    el('div', { class: 'doc-add' }, title, url, add))
}

/* ---------- Forms ---------- */
function contactSelect(selected) {
  return el('select', null, el('option', { value: '', text: '— No owner linked —' }),
    [...S.contacts].sort((a, b) => a.name.localeCompare(b.name)).map(c => el('option', { value: c.id, text: c.name, selected: selected === c.id })))
}
function openPropertyForm(p = {}) {
  const editing = !!p.id
  const v = k => p[k] ?? ''
  const f = {
    name: el('input', { value: v('name'), placeholder: 'Optional, e.g. Old Bank of America' }),
    address: el('input', { required: true, value: v('address'), placeholder: '2121 Cornell St' }),
    city: el('input', { value: v('city'), placeholder: 'Sarasota' }),
    contact_id: contactSelect(p.contact_id),
    stage: el('select', null, STAGES.map(s => el('option', { value: s, text: s, selected: (p.stage || 'Prospect') === s }))),
    product_type: el('select', null, el('option', { value: '', text: '—' }), PRODUCT_TYPES.map(t => el('option', { value: t, text: t, selected: p.product_type === t || p._type === t }))),
    building_sf: el('input', { type: 'number', value: v('building_sf') }), year_built: el('input', { type: 'number', value: v('year_built') }),
    asking_price: el('input', { type: 'number', value: v('asking_price') }), est_value: el('input', { type: 'number', value: v('est_value') }),
    notes: el('textarea', { rows: 4, text: v('notes') }),
  }
  const err = el('div', { class: 'err' }), save = el('button', { class: 'btn primary', type: 'submit' }, editing ? 'Save property' : 'Add property')
  const n = s => s === '' ? null : Number(s)
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault(); save.disabled = true; err.textContent = ''
    const addr = f.address.value.trim(), city = f.city.value.trim()
    const row = {
      name: f.name.value.trim() || null, address: addr, city: city || null, contact_id: f.contact_id.value || null,
      product_type: f.product_type.value || null, building_sf: n(f.building_sf.value), year_built: n(f.year_built.value),
      asking_price: n(f.asking_price.value), est_value: n(f.est_value.value), notes: f.notes.value.trim() || null, updated_at: nowIso(),
    }
    const addrChanged = !editing || addr !== (p.address || '') || city !== (p.city || '')
    if (addrChanged) row.address_query = p.address_query && !editing ? p.address_query : (/,/.test(addr) ? addr : [addr, city, 'FL'].filter(Boolean).join(', '))
    if (!editing || f.stage.value !== p.stage) { row.stage = f.stage.value; row.stage_updated_at = nowIso() }
    try {
      if (editing) {
        if (addrChanged) Object.assign(row, { lat: null, lng: null, parcel_id: null, parcel_checked_at: null })
        const { error } = await sb.from('properties').update(row).eq('id', p.id); if (error) throw error
        LOC.tried.delete(p.id)
      } else {
        for (const k of ['lat', 'lng', 'parcel_id', 'lot_sf', 'just_value', 'last_sale_price', 'last_sale_date', 'use_code', 'owner_of_record', 'owner_mailing', 'parcel_checked_at', 'location_note']) if (p[k] != null) row[k] = p[k]
        const { data, error } = await sb.from('properties').insert(row).select('id').single(); if (error) throw error
        p = { id: data.id }
      }
      await loadTable('properties'); render({ soft: true }); openProperty(p.id); locateMissing()
      toast(editing ? 'Saved' : 'Property added')
    } catch (x) { err.textContent = x.message || String(x); save.disabled = false }
  } },
    el('h2', { text: editing ? 'Edit property' : 'New property' }),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Address', f.address), el('label', { class: 'f' }, 'City', f.city)),
    el('label', { class: 'f' }, 'Name', f.name),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Owner contact', f.contact_id), el('label', { class: 'f' }, 'Stage', f.stage)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Product type', f.product_type), el('label', { class: 'f' }, 'Building SF', f.building_sf)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Asking price', f.asking_price), el('label', { class: 'f' }, 'Your value (BOV)', f.est_value)),
    el('label', { class: 'f' }, 'Year built', f.year_built),
    el('label', { class: 'f' }, 'Notes', f.notes),
    el('div', { class: 'muted', style: 'font-size:12px', text: 'Building size, lot, year, value and last sale fill in automatically from county parcel data once it’s on the map.' }),
    err, el('div', { class: 'actions' }, save, el('button', { class: 'btn', type: 'button', onclick: () => editing ? openProperty(p.id) : closeDrawer() }, 'Cancel')))
  DRAWER.kind = null
  showDrawer(form)
}
/* Priority picker on a contact card: A / B / C, plus "Prospect" to send them back to the call list */
function priSelect(c) {
  const cur = c.priority || 'C'
  const s = el('select', null, PRIS.map(p => el('option', { value: p, text: `${priName(p)} — ${CADENCE[p].label}`, selected: cur === p })),
    el('option', { value: 'P', text: 'Prospect — move back to call list' }))
  s.addEventListener('change', e => { if (s.value !== 'P') return; e.stopImmediatePropagation(); s.value = cur; moveToProspect(c) })
  return s
}
/* Move a contact back onto the prospect list: their prospect record (or a new one) goes back in the call queue
   with all their numbers, their call history is saved into the prospect's notes and log (so KPIs keep it), then the contact card is removed */
async function moveToProspect(c) {
  const hist = convosFor(c.id).slice().sort((a, b) => String(a.talked_on).localeCompare(String(b.talked_on)))
  if (!confirm(`Move ${c.name} back to your prospect list?\n\nThey go back in the call queue with their numbers and buildings. Their ${hist.length} logged conversation${hist.length === 1 ? '' : 's'} are saved into the prospect's notes, past calls stay in your KPIs, and the contact card is removed.`)) return
  try {
    const T = ymd(today())
    const props = propsFor(c.id)
    const addr = c.address || props[0]?.address || null
    // 1. Find their prospect record: the one this contact came from, else one with the same name (and building)
    let { data: pr } = await sb.from('prospects').select('*').eq('converted_contact_id', c.id).limit(1)
    let r = pr?.[0]
    if (!r) {
      const { data: same } = await sb.from('prospects').select('*').ilike('owner_name', c.name).neq('status', 'Removed').limit(5)
      r = (same || []).find(x => !addr || String(x.property_address || '').toLowerCase() === addr.toLowerCase()) || (same || [])[0]
    }
    const log = hist.map(v => `${v.talked_on}: ${isNote(v.notes) ? noteBody(v.notes) : v.notes}`).join('\n')
    const carry = [`Moved back from contacts ${T}.`, c.next_note ? `Last next step: ${c.next_note}` : null, log ? 'Call history:\n' + log : null].filter(Boolean).join('\n')
    const talks = hist.filter(v => !isNote(v.notes) && !isText(v.notes)).length
    if (r) {
      const { error } = await sb.from('prospects').update({ status: (r.attempts || talks) ? 'Attempted' : 'New', converted_contact_id: null, next_attempt_on: T,
        notes: [r.notes, carry].filter(Boolean).join('\n'), email: r.email || c.email || null, updated_at: nowIso() }).eq('id', r.id)
      if (error) throw error
    } else {
      const p0 = props[0] || {}
      const { data: ins, error } = await sb.from('prospects').insert({ owner_name: c.name, company: c.company || null, email: c.email || null,
        property_address: addr, city: c.city || p0.city || null, county: c.county || p0.county || null, lat: c.lat ?? p0.lat ?? null, lng: c.lng ?? p0.lng ?? null,
        parcel_id: c.parcel_id || p0.parcel_id || null, product_type: p0.product_type || null, building_sf: p0.building_sf || null, owner_of_record: p0.owner_of_record || null,
        status: talks ? 'Attempted' : 'New', attempts: talks, next_attempt_on: T, source: 'Moved back from contacts', title: 'Owner',
        notes: [c.notes, carry].filter(Boolean).join('\n') }).select('*').single()
      if (error) throw error
      r = ins
    }
    // 2. Every number on the card goes onto the prospect (duplicates skipped)
    const nums = (S.phones || []).filter(ph => ph.contact_id === c.id).map(ph => ({ phone: ph.phone, notes: [ph.person_name && ph.person_name !== c.name ? ph.person_name : null, ph.notes].filter(Boolean).join(' · ') || null, status: ph.status }))
    if (c.phone && !nums.some(n => String(n.phone).replace(/\D/g, '') === String(c.phone).replace(/\D/g, ''))) nums.push({ phone: c.phone, notes: null, status: 'Untested' })
    const OK = ['Untested', 'Good', 'Voicemail', 'No answer', 'Owner VM', 'Wrong number', 'Disconnected']
    if (nums.length) {
      const { error } = await sb.from('prospect_phones').upsert(nums.map(n => ({ prospect_id: r.id, phone: n.phone, status: OK.includes(n.status) ? n.status : 'Untested', attempts: 0, notes: n.notes })), { onConflict: 'prospect_id,digits', ignoreDuplicates: true })
      if (error) throw error
    }
    // 3. Keep the calls in the KPIs: each logged call becomes a dial on the prospect's log
    const kind = n => { const k = convKind(n); return k === 'na' ? 'No answer' : k === 'vm' ? 'Left voicemail' : 'Spoke' }
    const calls = hist.filter(v => !isNote(v.notes) && !isText(v.notes)).map(v => ({ prospect_id: r.id, phone_id: null, outcome: `${kind(v.notes)} (moved back from contacts)`, notes: v.notes, called_at: v.talked_on + 'T16:00:00Z' }))
    if (calls.length) { const { error } = await sb.from('prospect_calls').insert(calls); if (error) throw error }
    // 4. Remove the contact card
    for (const t of ['conversations', 'properties', 'contact_phones']) { const { error } = await sb.from(t).delete().eq('contact_id', c.id); if (error) throw error }
    const { error: e4 } = await sb.from('contacts').delete().eq('id', c.id); if (e4) throw e4
    closeDrawer(); toast(`${c.name} is back on your prospect list`)
    await loadAll(); refreshProspects(); render({ soft: true })
  } catch (x) { toast('Couldn’t move them: ' + (x.message || x)) }
}
/* Permanently delete a contact with their logged conversations and linked properties */
async function deleteContact(c, btn) {
  const nConv = convosFor(c.id).length, nProp = propsFor(c.id).length
  const extra = [nConv ? `${nConv} conversation${nConv > 1 ? 's' : ''}` : '', nProp ? `${nProp} propert${nProp > 1 ? 'ies' : 'y'}` : ''].filter(Boolean).join(' and ')
  if (!confirm(`Delete ${c.name}${extra ? ' and their ' + extra : ''}? This can't be undone.`)) return
  if (btn) { btn.disabled = true; btn.textContent = 'Deleting…' }
  for (const t of ['conversations', 'properties']) {
    const { error } = await sb.from(t).delete().eq('contact_id', c.id)
    if (error) { toast(error.message); if (btn) { btn.disabled = false; btn.textContent = 'Delete contact' } return }
  }
  const { error } = await sb.from('contacts').delete().eq('id', c.id)
  if (error) { toast(error.message); if (btn) { btn.disabled = false; btn.textContent = 'Delete contact' } return }
  S.contacts = S.contacts.filter(x => x.id !== c.id)
  S.convos && (S.convos = S.convos.filter(x => x.contact_id !== c.id))
  S.props && (S.props = S.props.filter(x => x.contact_id !== c.id))
  closeDrawer(); toast(`${c.name} deleted`); loadAll().then(() => render({ soft: true })).catch(() => render({ soft: true }))
}
function openContactForm(c = {}) {
  const editing = !!c.id
  const v = k => c[k] ?? ''
  const f = {
    name: el('input', { required: true, value: v('name') }),
    company: el('input', { value: v('company') }),
    phone: el('input', { type: 'tel', value: v('phone') }),
    email: el('input', { type: 'email', value: v('email') }),
    priority: c.id ? priSelect(c) : el('select', null, PRIS.map(p => el('option', { value: p, text: `${priName(p)} — ${CADENCE[p].label}`, selected: (c.priority || 'C') === p }))),
    contact_type: el('select', null, TYPES.map(t => el('option', { value: t, text: t, selected: (c.contact_type || 'Seller') === t }))),
    address: el('input', { value: v('address'), placeholder: '2121 Cornell St' }),
    city: el('input', { value: v('city'), placeholder: 'Sarasota' }),
    next_follow_up: el('input', { type: 'date', value: v('next_follow_up') }),
    next_time: el('input', { type: 'time', value: v('next_time') }),
    next_note: el('input', { value: v('next_note') }),
    notes: el('textarea', { rows: 4, text: v('notes') }),
    first: el('textarea', { rows: 3, placeholder: 'Optional — saved as the first dated conversation' }),
  }
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary', type: 'submit' }, editing ? 'Save changes' : 'Add contact')
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault(); err.textContent = ''; save.disabled = true
    try {
      const addr = f.address.value.trim(), city = f.city.value.trim()
      const aq = addr ? (/,/.test(addr) ? addr : [addr, city, 'FL'].filter(Boolean).join(', ')) : null
      const row = {
        name: f.name.value.trim(), company: f.company.value.trim() || null, phone: f.phone.value.trim() || null, email: f.email.value.trim() || null,
        priority: f.priority.value, contact_type: f.contact_type.value, address: addr || null, city: city || null, address_query: aq,
        next_follow_up: f.next_follow_up.value || null, next_time: f.next_time.value || null, next_note: f.next_note.value.trim() || null, notes: f.notes.value.trim() || null, updated_at: nowIso(),
      }
      let id = c.id
      if (editing) {
        const { error } = await sb.from('contacts').update(row).eq('id', c.id); if (error) throw error
      } else {
        id = slug(row.name); let n = 2
        while (contactById(id)) id = slug(row.name) + '-' + n++
        row.id = id
        if (!row.next_follow_up) row.next_follow_up = ymd(addCadence(today(), row.priority))
        if (f.first.value.trim()) row.last_contact = ymd(today())
        const { error } = await sb.from('contacts').insert(row); if (error) throw error
        if (f.first.value.trim()) { const { error: e2 } = await sb.from('conversations').insert({ contact_id: id, talked_on: ymd(today()), notes: f.first.value.trim() }); if (e2) throw e2 }
      }
      // Make sure the main property exists as its own record
      if (addr && !S.props.some(p => p.contact_id === id && p.address.toLowerCase() === addr.toLowerCase())) {
        const seed = c.seedProperty || {}
        await sb.from('properties').insert({ ...seed, contact_id: id, address: addr, city: city || null, address_query: aq, stage: f.first.value.trim() || editing ? 'Contacted' : 'Prospect' })
      }
      await Promise.all([loadTable('contacts'), loadTable('conversations'), loadTable('properties')])
      render({ soft: true }); openContact(id); locateMissing()
      toast(editing ? 'Saved' : 'Contact added')
    } catch (x) { err.textContent = x.message || String(x); save.disabled = false }
  } },
    el('h2', { text: editing ? 'Edit contact' : 'New contact' }),
    el('label', { class: 'f' }, 'Name', f.name),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Phone', f.phone), el('label', { class: 'f' }, 'Email', f.email)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Priority', f.priority), el('label', { class: 'f' }, 'Type', f.contact_type)),
    el('label', { class: 'f' }, 'Company / entity', f.company),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Main property address', f.address), el('label', { class: 'f' }, 'City', f.city)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Next follow-up', f.next_follow_up), el('label', { class: 'f' }, 'Time (optional)', f.next_time)),
    el('label', { class: 'f' }, 'Next step', f.next_note),
    el('label', { class: 'f' }, 'About this contact', f.notes),
    editing ? null : el('label', { class: 'f' }, 'Notes from this first conversation', f.first),
    el('div', { class: 'muted', style: 'font-size:12px', text: editing ? 'Add more buildings from the contact’s Properties section.' : 'Leave the follow-up date blank to set it by priority. The property is added to your pipeline and placed on the map automatically.' }),
    err, el('div', { class: 'actions' }, save, el('button', { class: 'btn', type: 'button', onclick: () => editing ? openContact(c.id) : closeDrawer() }, 'Cancel')))
  DRAWER.kind = null
  showDrawer(form)
  f.name.focus()
}

/* ---------- Buyers ---------- */
const B = { q: '', results: null, busy: false }
function buyersView() {
  const search = el('input', { class: 'search', type: 'search', placeholder: 'Try “sarasota office buyer” or “medical”', value: B.q, 'data-keep': 'bq',
    oninput: e => { B.q = e.target.value }, onkeydown: e => { if (e.key === 'Enter') runSearch() } })
  async function runSearch() {
    const q = B.q.trim()
    if (!q) { B.results = null; render({ soft: true }); return }
    B.busy = true; render({ soft: true })
    const { data, error } = await sb.rpc('search_crm', { q })
    B.busy = false; B.results = error ? { error: error.message } : data; render({ soft: true })
  }
  const list = S.buyers
  return el('div', null,
    el('div', { class: 'head' }, el('div', null, el('h1', { text: 'Buyers' }), el('p', { class: 'muted', text: `${list.length} buyer${list.length === 1 ? '' : 's'} with criteria` })),
      el('button', { class: 'btn primary', onclick: () => openBuyerForm() }, '+ New buyer')),
    el('div', { class: 'filters' }, search, el('button', { class: 'btn', onclick: runSearch, disabled: B.busy }, B.busy ? 'Searching…' : 'Search CRM')),
    B.results ? el('div', null,
      el('div', { class: 'section-title', text: 'Search results' }),
      el('div', { class: 'card' }, B.results.error ? el('div', { class: 'empty err', text: B.results.error }) :
        B.results.length ? el('ul', { class: 'list' }, B.results.map(r => el('li', { class: 'item', onclick: () => {
          const b = S.buyers.find(b => String(b.id) === String(r.ref))
          const c = contactById(r.ref) || S.contacts.find(x => x.name === r.name) || (b && contactById(b.contact_id))
          if (c) openContact(c.id); else if (b) openBuyerForm(b)
        } },
          el('span', { class: 'tag', text: r.kind }),
          el('div', { class: 'who' }, el('div', { class: 'name', text: r.name }), el('div', { class: 'sub', text: r.summary || '' })))))
          : el('div', { class: 'empty', text: 'No matches.' }))) : null,
    el('div', { class: 'section-title', text: 'All buyers' }),
    el('div', { class: 'card' }, list.length ? el('ul', { class: 'list' }, list.map(b => { const mc = matchesForBuyer(b).length; return el('li', { class: 'item', onclick: () => openBuyerForm(b) },
      el('div', { class: 'who' },
        el('div', { class: 'name' }, b.name, b.in_1031 ? el('span', { class: 'tag Buyer', text: '1031' }) : null, mc ? el('span', { class: 'match-badge', text: `${mc} propert${mc > 1 ? 'ies' : 'y'} fit` }) : null),
        el('div', { class: 'sub', text: buyerCriteria(b) || 'No criteria yet' })),
      b.phone ? el('a', { class: 'tel', href: telHref(b.phone), onclick: e => e.stopPropagation(), text: b.phone }) : null) }))
      : el('div', { class: 'empty', text: 'No buyers yet.' })))
}
const sfRange = b => b.min_sf || b.max_sf ? `${b.min_sf ? num(b.min_sf) : '?'}–${b.max_sf ? num(b.max_sf) : '?'} SF` : ''
const priceRange = b => b.min_price || b.max_price ? `${money(b.min_price)}–${money(b.max_price)}` : ''
function openBuyerForm(b = {}) {
  const editing = !!b.id
  const csv = a => (a || []).join(', ')
  const f = {
    contact_id: contactSelect(b.contact_id),
    name: el('input', { required: true, value: b.name || '' }), company: el('input', { value: b.company || '' }),
    phone: el('input', { value: b.phone || '' }), email: el('input', { value: b.email || '' }),
    markets: el('input', { value: csv(b.markets), placeholder: 'Sarasota, Pinellas, Tampa' }),
    product_types: el('input', { value: csv(b.product_types), placeholder: 'Office, Medical office' }),
    min_sf: el('input', { type: 'number', value: b.min_sf ?? '' }), max_sf: el('input', { type: 'number', value: b.max_sf ?? '' }),
    min_price: el('input', { type: 'number', value: b.min_price ?? '' }), max_price: el('input', { type: 'number', value: b.max_price ?? '' }),
    in_1031: el('input', { type: 'checkbox', checked: !!b.in_1031 }), exchange_deadline: el('input', { type: 'date', value: b.exchange_deadline || '' }),
    notes: el('textarea', { rows: 4, text: b.notes || '' }),
  }
  f.contact_id.onchange = () => { const c = contactById(f.contact_id.value); if (c) { f.name.value ||= c.name; f.phone.value ||= c.phone || ''; f.email.value ||= c.email || ''; f.company.value ||= c.company || '' } }
  const list = s => s.split(',').map(x => x.trim()).filter(Boolean)
  const n = s => s === '' ? null : Number(s)
  const err = el('div', { class: 'err' }), save = el('button', { class: 'btn primary', type: 'submit' }, editing ? 'Save buyer' : 'Add buyer')
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault(); save.disabled = true; err.textContent = ''
    const row = { contact_id: f.contact_id.value || null, name: f.name.value.trim(), company: f.company.value.trim() || null, phone: f.phone.value.trim() || null, email: f.email.value.trim() || null,
      markets: list(f.markets.value), product_types: list(f.product_types.value), min_sf: n(f.min_sf.value), max_sf: n(f.max_sf.value),
      min_price: n(f.min_price.value), max_price: n(f.max_price.value), in_1031: f.in_1031.checked, exchange_deadline: f.exchange_deadline.value || null,
      notes: f.notes.value.trim() || null, updated_at: nowIso() }
    const { error } = editing ? await sb.from('buyers').update(row).eq('id', b.id) : await sb.from('buyers').insert(row)
    if (error) { err.textContent = error.message; save.disabled = false; return }
    await loadTable('buyers'); closeDrawer(); render({ soft: true }); toast('Buyer saved')
  } },
    el('h2', { text: editing ? 'Edit buyer' : 'New buyer' }),
    editing ? buyerPropsSection(b) : null,
    el('label', { class: 'f' }, 'Linked contact', f.contact_id),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Name', f.name), el('label', { class: 'f' }, 'Company', f.company)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Phone', f.phone), el('label', { class: 'f' }, 'Email', f.email)),
    el('label', { class: 'f' }, 'Markets (comma separated)', f.markets),
    el('label', { class: 'f' }, 'Product types (comma separated)', f.product_types),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Min SF', f.min_sf), el('label', { class: 'f' }, 'Max SF', f.max_sf)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Min price', f.min_price), el('label', { class: 'f' }, 'Max price', f.max_price)),
    el('div', { class: 'row2' }, el('label', { class: 'f', style: 'flex-direction:row;align-items:center;gap:8px' }, f.in_1031, 'In a 1031 exchange'), el('label', { class: 'f' }, '1031 deadline', f.exchange_deadline)),
    el('label', { class: 'f' }, 'Notes', f.notes),
    err, el('div', { class: 'actions' }, save, el('button', { class: 'btn', type: 'button', onclick: closeDrawer }, 'Cancel'),
      b.contact_id ? el('button', { class: 'btn ghost', type: 'button', onclick: () => openContact(b.contact_id) }, 'Open contact') : null))
  DRAWER.kind = null
  showDrawer(form)
}

/* ---------- Prospects (owners not yet talked to) ---------- */
const P = { county: localStorage.getItem('pCounty') || '', list: localStorage.getItem('pList') || '', lists: [], status: 'tocall', own: 'nopublic', q: '', page: 0, rows: [], total: 0, counts: [], loading: false, loaded: false, reqId: 0 }
const P_PAGE = 50
const P_STATUS = { tocall: ['New', 'Attempted'], never: ['New', 'Attempted'], today: null, later: ['Attempted'], reached: ['Reached'], bad: ['Bad data'], ni: ['Not interested'], dnc: ['Do not call'], converted: ['Converted'], onmkt: null, inst: null, all: null }
const P_STATUS_LABEL = { tocall: 'To call', never: 'Haven’t called', ownervm: 'Good # (left VM)', today: 'Called today', later: 'Retry later', reached: 'Reached', bad: 'Needs skip trace', ni: 'Not interested', dnc: 'Do not call', converted: 'Converted', onmkt: 'On market', inst: 'Institutional', all: 'All' }
const PHONE_BAD = ['Wrong number', 'Disconnected', 'Do not call']
const P_OWN = { nopublic: ['Skip public/institutional', null], verified: ['Owner verified', null], unverified: ['Owner not verified yet', null], public: ['Public/institutional', null], all: ['Everyone', null] }
const OWN_TAG = { 'Owner match': ['✓ owner', 'own-ok', 'County records list this person (or their family) as owner'], 'Company match': ['✓ company', 'own-ok', 'County records list their company as owner'], 'Different owner': ['owner differs', 'own-q', 'County records show a different owner name — confirm on the call'], 'Public/institution': ['public owner', 'own-x', 'Owned by a government, hospital, school or similar'], 'Not checked': ['not checked', 'own-q', 'Could not match this parcel in county records'], 'Not found': ['owner not found', 'own-q', 'Parcel not in county data — likely an office condo'], 'Out of market': ['out of market', 'own-x', 'Outside Florida'] }
const ownTag = r => { const t = OWN_TAG[r.ownership_check]; return t ? el('span', { class: 'otag ' + t[1], title: t[2], text: t[0] }) : null }
// How each person on a building checks out against the LLC (Sunbiz) and county records
const VERIFY_TAG = { 'LLC manager': ['✓ on the LLC', 'own-ok', 'Listed as a manager/officer of the owning entity on Sunbiz'], 'County owner': ['✓ county owner', 'own-ok', 'Named as owner in county property records'], 'Unverified': ['not verified', 'own-q', 'Not yet matched to the LLC or county records'], 'Not on LLC/county': ['not on LLC or county', 'own-x', 'Not on the LLC or in county records'] }
const verifyTag = v => { const t = VERIFY_TAG[v || 'Unverified']; return t ? el('span', { class: 'otag ' + t[1], title: t[2], text: t[0] }) : null }
const phoneRank = s => ({ Good: 0, 'Owner VM': 0, Untested: 1, 'No answer': 2, Voicemail: 2, 'Wrong number': 8, Disconnected: 8, 'Do not call': 9 }[s] ?? 5)
const fmtPhone = v => { const d = String(v).replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : String(v).trim() }
const bTitle = b => b.property_name || b.address || 'Unknown address'
// Clickable building address (Google Maps) shown next to the owner's name while calling
const bAddrLink = (b, cls = 'call-addr') => b && (b.address || b.city) ? el('a', { class: cls, href: mapsHref([b.address, b.city, 'FL', b.zip].filter(Boolean).join(', ')), target: '_blank', rel: 'noopener', title: 'Open in Google Maps', onclick: e => e.stopPropagation(), text: '📍 ' + [b.address || bTitle(b), b.city].filter(Boolean).join(', ') }) : null
const bStatus = b => b.any_converted ? 'Converted' : b.callable > 0 ? (b.attempts ? 'Attempted' : 'New') : b.any_reached ? 'Reached' : b.any_ni ? 'Not interested' : b.any_dnc ? 'Do not call' : 'Bad data'
// Same key the database uses to group people into buildings
const bkeyOf = (addr, city) => String(addr || '').replace(/[.,#]/g, '').replace(/\s+/g, ' ').trim().toUpperCase() + '|' + String(city || '').trim().toUpperCase()

/* The prospect list is one card per BUILDING; every owner/manager hangs off it with their own numbers */
function applyBuildingFilters(q) {
  if (P.list) q = q.eq('list_name', P.list) // a named call list (e.g. "120 Days + On Market") keeps every tab inside that list
  if (P.county) q = P.county === 'Unknown' ? q.is('county', null) : q.eq('county', P.county)
  q = q.gt('n_people', 0)
  if (P.own === 'nopublic') q = q.neq('best_rank', 4)
  else if (P.own === 'verified') q = q.eq('has_verified', true)
  else if (P.own === 'unverified') q = q.or('has_verified.is.null,has_verified.eq.false')
  else if (P.own === 'public') q = q.eq('best_rank', 4)
  return q
}
async function loadProspectCounts() {
  const { data, error } = await sb.rpc('prospect_building_county_counts')
  if (!error) P.counts = data || []
  const { data: lists } = await sb.rpc('prospect_list_names')
  P.lists = lists || []
  if (P.list && P.lists.length && !P.lists.some(l => l.list_name === P.list)) { P.list = ''; try { localStorage.removeItem('pList') } catch { } }
  // Buildings where nobody has been dialed yet — shown on the "Haven't called" tab
  let nq = sb.from('prospect_building_list').select('id', { count: 'exact', head: true }).gt('callable', 0).eq('attempts', 0).neq('best_rank', 4).eq('on_contact', false).eq('institutional', false)
  if (P.county) nq = P.county === 'Unknown' ? nq.is('county', null) : nq.eq('county', P.county)
  if (P.list) nq = nq.eq('list_name', P.list)
  const { count } = await nq
  P.neverCount = count ?? null
}
async function loadProspects() {
  const my = ++P.reqId
  P.loading = true
  let q = sb.from('prospect_building_list').select('*', { count: 'exact' })
  const pd = phoneQuery(P.q.trim())
  const term = P.q.trim().replace(/[%,()*]/g, ' ').trim().toLowerCase()
  const T0 = ymd(today())
  if (pd) q = q.gt('n_people', 0).like('digits', `%${pd}%`) // a phone search looks across every building, ignoring tabs and filters
  else if (term) {
    // A name/address search looks across every building (all tabs, all counties), including people hidden in the cleanup
    const words = term.split(/\s+/).filter(Boolean)
    let sq = sb.from('prospect_building_search').select('id')
    for (const w of words) sq = sq.ilike('all_text', `%${w}%`)
    const { data: hits } = await sq.limit(500)
    if (my !== P.reqId) return
    const ids = (hits || []).map(h => h.id)
    q = q.in('id', ids.length ? ids : [-1])
    if (P.list) q = q.eq('list_name', P.list) // searching inside a call list stays inside it
  } else {
    q = applyBuildingFilters(q)
    // A building that's already on one of your contact cards (anyone on it converted, or it's a contact's property) leaves the calling tabs
    if (P.status !== 'converted' && P.status !== 'inst' && P.status !== 'all') q = q.eq('on_contact', false)
    // Institutional owners (REITs, health systems, funds…) you've flagged stay off every calling tab
    if (P.status === 'inst') q = q.eq('institutional', true); else if (P.status !== 'all') q = q.eq('institutional', false)
    if (P.status === 'tocall') q = q.gt('callable', 0).or(`next_due.is.null,next_due.lte.${T0}`) // never-called owners + anyone due today
    else if (P.status === 'never') q = q.gt('callable', 0).eq('attempts', 0)
    else if (P.status === 'ownervm') q = q.eq('has_owner_vm', true)
    else if (P.status === 'later') q = q.gt('callable', 0).gt('next_due', T0)
    else if (P.status === 'today') { const m = new Date(); m.setHours(0, 0, 0, 0); q = q.gte('last_attempt_at', m.toISOString()) }
    else if (P.status === 'reached') q = q.eq('any_reached', true)
    else if (P.status === 'ni') q = q.eq('any_ni', true)
    else if (P.status === 'dnc') q = q.eq('any_dnc', true)
    else if (P.status === 'converted') q = q.eq('on_contact', true)
    else if (P.status === 'onmkt') q = q.eq('priority', 'M')
    else if (P.status === 'bad') q = q.eq('callable', 0).eq('all_bad', true)
  }
  // Owners with numbers to dial first; buildings with no live numbers sink to the bottom
  // Work through the whole list first: every building never called comes before any callback or retry;
  // after that, follow-ups he scheduled, then no-answer retries (fewest tries first)
  if (P.status === 'tocall') q = q.order('no_live').order('called_before').order('callback_on', { ascending: true, nullsFirst: false }).order('attempts').order('next_due').order('best_rank').order('address')
  else if (P.status === 'later' || P.status === 'ownervm') q = q.order('no_live').order('next_due').order('address')
  else if (P.status === 'never') q = q.order('no_live').order('best_rank').order('address')
  else if (P.status === 'today') q = q.order('last_attempt_at', { ascending: false })
  else q = q.order('updated_at', { ascending: false })
  q = q.range(P.page * P_PAGE, P.page * P_PAGE + P_PAGE - 1)
  const { data, error, count } = await q
  if (my !== P.reqId) return
  P.loading = false; P.loaded = true
  if (error) { toast(error.message); return }
  P.rows = data || []; P.total = count || 0
}
async function refreshProspects() { MAP.cold = null; await Promise.all([loadProspects(), loadProspectCounts()]); if (S.tab === 'prospects') render({ soft: true }) }

function prospectsView() {
  if (!P.loaded && !P.loading) refreshProspects()
  const totalAll = P.counts.reduce((s, c) => s + Number(c.total), 0)
  const toCallAll = P.counts.reduce((s, c) => s + Number(c.to_call), 0)
  const T = ymd(today())
  const search = el('input', { class: 'search', type: 'search', placeholder: 'Search address, owner, LLC, city, phone…', value: P.q, 'data-keep': 'pq2',
    oninput: e => { P.q = e.target.value; clearTimeout(P.searchTimer); P.searchTimer = setTimeout(() => { P.page = 0; refreshProspects() }, 300) } })
  const pages = Math.max(1, Math.ceil(P.total / P_PAGE))
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'Prospects' }), el('p', { class: 'muted', text: totalAll ? `${totalAll.toLocaleString()} buildings · ${toCallAll.toLocaleString()} with owners still to call` : 'Buildings whose owners you haven’t talked to yet' })),
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary blockstart', title: 'Auto-dial through this list: dials, asks the outcome when you come back from the call, then dials the next number', onclick: () => BLOCK.on ? endBlock() : startBlock() }, BLOCK.on ? 'End call block' : 'Start call block'),
        el('button', { class: 'btn', onclick: exportSkipTrace }, 'Skip-trace list'),
        el('button', { class: 'btn', onclick: () => openProspectForm() }, '+ Prospect'),
        el('button', { class: 'btn primary', onclick: openImport }, 'Import CSV'))),
    P.lists.length ? el('div', { class: 'filters list-pick' },
      el('select', { class: 'chip' + (P.list ? ' on' : ''), title: 'Work one call list at a time — every tab, the search and “next” stay inside it', onchange: e => setPF({ list: e.target.value }) },
        el('option', { value: '', text: 'All lists (whole database)', selected: !P.list }),
        P.lists.map(l => el('option', { value: l.list_name, text: `${l.list_name} · ${Number(l.to_call).toLocaleString()} to call / ${Number(l.total).toLocaleString()}`, selected: P.list === l.list_name })))) : null,
    el('div', { class: 'filters county-chips' },
      el('button', { class: 'chip' + (!P.county ? ' on' : ''), onclick: () => setPF({ county: '' }) }, `All counties${toCallAll ? ' · ' + toCallAll.toLocaleString() : ''}`),
      P.counts.map(c => el('button', { class: 'chip' + (P.county === c.county ? ' on' : ''), onclick: () => setPF({ county: c.county }) }, `${c.county} · ${Number(c.to_call).toLocaleString()}`))),
    el('div', { class: 'filters status-tabs' }, Object.entries(P_STATUS_LABEL).map(([k, v]) => el('button', { class: 'chip' + (P.status === k ? ' on' : ''), onclick: () => setPF({ status: k }) }, k === 'tocall' ? 'To call' : k === 'never' && P.neverCount != null ? `${v} · ${P.neverCount.toLocaleString()}` : v))),
    el('div', { class: 'filters' }, search,
      el('select', { class: 'chip', title: 'Checked against the LLC (Sunbiz) and county property records', onchange: e => setPF({ own: e.target.value }) }, Object.entries(P_OWN).map(([k, v]) => el('option', { value: k, text: v[0], selected: P.own === k })))),
    (() => {
      const d = phoneQuery(P.q.trim())
      const t = d ? null : P.q.trim().toLowerCase()
      if (!d && (!t || t.length < 3)) return null
      const cs = d ? S.contacts.filter(c => cardHasDigits(c, d))
        : S.contacts.filter(c => t.split(/\s+/).every(w => [c.name, c.company].join(' ').toLowerCase().includes(w)))
      return cs.length ? [el('div', { class: 'section-title', text: `In your contacts (${cs.length})` }), el('div', { class: 'card', style: 'margin-bottom:10px' }, el('ul', { class: 'list' }, cs.map(c => contactRow(c))))] : null
    })(),
    !totalAll && P.loaded ? el('div', { class: 'card empty-state' },
      el('h3', { text: 'No prospects yet' }),
      el('p', { class: 'muted', text: 'Import a CSV of owners (name, property address, county, and any phone columns). Excel files: File → Save As → CSV. Or send the file to Claude and it will load it for you.' }),
      el('button', { class: 'btn primary', onclick: openImport }, 'Import CSV')) :
    el('div', { class: 'card' },
      P.loading && !P.rows.length ? el('div', { class: 'empty', text: 'Loading…' }) :
      P.rows.length ? el('ul', { class: 'list' }, P.rows.map(b => {
        const fuDue = b.callback_on && b.callback_on <= T
        const st = bStatus(b)
        return el('li', { class: 'item', onclick: () => openBuilding(b.id) },
          b.priority ? el('span', { class: 'pri ' + b.priority, text: priTxt(b.priority), title: priName(b.priority) }) : el('span', { class: 'pstat ' + slug(st), title: st }),
          el('div', { class: 'who' },
            el('div', { class: 'name' }, bTitle(b), b.city ? el('span', { class: 'muted', style: 'font-weight:400', text: b.city }) : null,
              b.n_people > 1 ? el('span', { class: 'tag', text: `${b.n_people} owners` }) : null,
              b.has_verified ? el('span', { class: 'otag own-ok', text: '✓ verified' }) : null,
              b.has_owner_vm ? el('span', { class: 'otag own-ok', title: 'You left a voicemail and confirmed this is the owner’s number', text: '✓ owner VM' }) : null,
              b.any_converted ? el('span', { class: 'tag', text: 'contact' }) : null,
              b.list_name && (P.status === 'bad' || !P.list) ? el('span', { class: 'tag', title: 'Call list this building came from', text: b.list_name }) : null,
              b.attempts ? el('span', { class: 'tag', text: `${b.attempts} attempt${b.attempts > 1 ? 's' : ''}` }) : null,
              b.callback_note ? el('span', { class: fuDue ? 'late' : 'tag fu', text: `📅 ${fuDue ? 'follow-up due' : 'follow-up ' + fmt(b.callback_on, { weekday: 'short', month: 'short', day: 'numeric' })}${b.callback_time ? ' · ' + fmtTime(b.callback_time) : ''}` })
              : null), // no-answer / voicemail retries aren't "callbacks" — only follow-ups Cole set himself are flagged
            P.q.trim() && !phoneQuery(P.q.trim()) ? (() => { const ws = P.q.trim().toLowerCase().split(/\s+/); const hit = String(b.names || '').split(' · ').find(n => ws.every(w => n.toLowerCase().includes(w))); return hit ? el('div', { class: 'sub', style: 'font-weight:600', text: '👤 ' + hit }) : !String(b.search_text || '').includes(ws[0]) || !ws.every(w => String(b.search_text || '').includes(w)) ? el('div', { class: 'sub', text: '👤 match is someone hidden in the cleanup — open the card → Show removed' }) : null })() : null,
            el('div', { class: 'sub', text: [b.callback_note ? '→ ' + b.callback_note : null, b.names, b.owner_of_record && !String(b.names || '').toUpperCase().includes(String(b.owner_of_record).toUpperCase()) ? b.owner_of_record : null, b.building_sf ? num(b.building_sf) + ' SF' : b.product_type, `${b.live_phones}/${b.all_phones} numbers live`].filter(Boolean).join(' · ') })),
          el('button', { class: 'btn small ghost inst-btn' + (b.institutional ? ' on' : ''), title: b.institutional ? 'Institutional — click to put it back in your calling tabs' : 'Mark this building institutional (takes it off your calling tabs)', onclick: e => { e.stopPropagation(); toggleInstitutional(b, e.currentTarget) } }, b.institutional ? 'Institutional ✓' : 'Institutional'),
          paButton(b, { cls: 'btn small ghost pa-btn', label: '🏛' }))
      })) : el('div', { class: 'empty', text: !P.loaded ? 'Loading…' : phoneQuery(P.q.trim()) ? `No prospect has a number containing ${phoneQuery(P.q.trim())}${S.contacts.some(c => cardHasDigits(c, phoneQuery(P.q.trim()))) ? ' — it’s on a contact above.' : '.'}` : 'No buildings match.' })),
    P.total > P_PAGE ? el('div', { class: 'pager' },
      el('button', { class: 'btn small', disabled: P.page === 0, onclick: () => { P.page--; refreshProspects() } }, '‹ Prev'),
      el('span', { class: 'muted', text: `Page ${P.page + 1} of ${pages} · ${P.total.toLocaleString()} buildings` }),
      el('button', { class: 'btn small', disabled: P.page + 1 >= pages, onclick: () => { P.page++; refreshProspects() } }, 'Next ›')) : null)
}
function setPF(patch) { Object.assign(P, patch, { page: 0 }); try { localStorage.setItem('pCounty', P.county); localStorage.setItem('pList', P.list) } catch { } P.rows = []; P.loading = true; render({ soft: true }); refreshProspects() }

/* Building drawer */
// Buildings you've opened, in order — "Previous" walks back through them even after the list re-sorts
const PHIST = []
const BCTX = { id: null, b: null, showRemoved: false, tab: 'call' }
function prevBuildingId(id) {
  const i = PHIST.lastIndexOf(id)
  if (i > 0) return PHIST[i - 1]
  const j = P.rows.findIndex(x => x.id === id)
  return j > 0 ? P.rows[j - 1].id : null
}
async function goPrevBuilding() {
  const id = BCTX.id, prev = prevBuildingId(id)
  if (!prev) { toast('This is the first building'); return }
  const i = PHIST.lastIndexOf(id)
  if (i > 0) PHIST.length = i // drop the current one so Previous keeps stepping back
  await openBuilding(prev, { back: true })
}
// Open the building a person belongs to (the one on screen if they're on it)
async function openProspect(personId) {
  if (BCTX.b && (BCTX.b.prospect_building_people || []).some(x => x.prospects?.id === personId)) return openBuilding(BCTX.id, { back: true })
  const { data } = await sb.from('prospect_building_people').select('building_id').eq('prospect_id', personId).limit(1)
  if (data?.[0]) return openBuilding(data[0].building_id)
  toast('That prospect isn’t tied to a building')
}
async function openBuilding(id, { back } = {}) {
  if (!back && PHIST[PHIST.length - 1] !== id) { PHIST.push(id); if (PHIST.length > 200) PHIST.shift() }
  const { data, error } = await sb.from('prospect_buildings')
    .select('*, prospect_building_people(role, verified, prospects(*, prospect_phones(*), prospect_calls(*), prospect_building_people(building_id, verified)))').eq('id', id).single()
  if (error) { toast(error.message); return }
  if (BCTX.id !== id) BCTX.tab = 'call'
  BCTX.id = id; BCTX.b = data
  DRAWER.kind = null
  showDrawer(buildingDetail(data))
}
const bPeople = b => (b.prospect_building_people || []).filter(x => x.prospects).map(x => ({ ...x.prospects, role: x.role, verified: x.verified }))
const VER_ORDER = { 'LLC manager': 0, 'County owner': 1, Unverified: 2, 'Not on LLC/county': 3 }
/* ---------- Listening on Prospects calls: your side becomes the attempt's note ---------- */
const PL = { rec: null, on: false, finals: [], interim: '', ph: null, pill: null, timer: null }
const plText = () => [...PL.finals, PL.interim].filter(Boolean)
function plSummary() {
  const segs = plText(); if (!segs.length) return ''
  const r = parseCall(segs)
  const said = segs.join('. ').replace(/\s+/g, ' ').trim()
  if (r.summary) return r.summary.slice(0, 600)
  return (r.body && r.body.length > 40 ? r.body : said.charAt(0).toUpperCase() + said.slice(1)).slice(0, 600)
}
function plPaint() {
  if (!PL.on) { PL.pill?.remove(); PL.pill = null; return }
  if (!PL.pill) { PL.pill = el('div', { class: 'plpill' }); document.body.append(PL.pill) }
  const words = plText().join(' ').split(/\s+/).filter(Boolean).length
  const who = BCTX.b ? bPeople(BCTX.b).find(r => (r.prospect_phones || []).some(x => x.id === PL.ph)) : null
  PL.pill.replaceChildren(el('i'), who ? el('span', { class: 'pl-who' }, el('b', { text: who.owner_name }), bAddrLink(BCTX.b)) : null, el('span', { text: `Listening · your mic${words ? ' · ' + words + ' words' : ''}` }), el('button', { class: 'btn small ghost', onclick: () => plStop() }, 'Stop'))
}
function plFill() {
  const n = BCTX.note; if (!n || n.dataset.typed) return
  n.value = plSummary()
}
function plStart(ph) {
  if (!SpeechRec) return
  plStop(); PL.finals = []; PL.interim = ''; PL.ph = ph?.id ?? null
  const rec = new SpeechRec(); rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true
  rec.onresult = e => {
    let interim = ''
    for (let i = e.resultIndex; i < e.results.length; i++) { const t = e.results[i][0].transcript.trim(); markPhrase(i); if (e.results[i].isFinal) { if (keepResult(e.results[i], PL.finals.at(-1), i)) PL.finals.push(t) } else interim += ' ' + t }
    PL.interim = voiceRecent(1500) ? interim.trim() : ''; plFill(); plPaint()
  }
  rec.onerror = e => { if (e.error === 'not-allowed') { toast('Mic blocked — allow the microphone for this site to get call notes'); plStop() } }
  rec.onend = () => { if (PL.on && PL.rec === rec) startRec(rec, PL.track) }
  PL.rec = rec; PL.on = true
  micTrack().then(track => { if (PL.rec !== rec || !PL.on) return; PL.track = track; startRec(rec, track) })
  plPaint()
}
function plStop() {
  PL.on = false; try { PL.rec?.stop() } catch { }
  PL.rec = null; PL.track = null; if (!LISTEN.on) releaseMic(); clearTimeout(PL.timer); plPaint()
}
// Start listening a moment after the dial so Webex opens first
const plArm = ph => { clearTimeout(PL.timer); PL.armed = ph?.id ?? null; PL.timer = setTimeout(() => plStart(ph), 1200) }

// Call Mode: leaving for Webex and coming back after hanging up opens the review screen
window.addEventListener('blur', () => { if (LISTEN.node && LISTEN.view === 'live' && LISTEN.dialedAt) LISTEN.away = true })
// Coming back to the CRM (hold/pause in Webex, switching windows) never ends the call screen — just nudges the Hang up button
const callModeBack = () => { if (LISTEN.node && LISTEN.view === 'live' && LISTEN.away && document.visibilityState === 'visible') { LISTEN.away = false; LISTEN.node.querySelector('.lbtn.solid')?.classList.add('nudge') } }
window.addEventListener('focus', callModeBack); document.addEventListener('visibilitychange', callModeBack)

/* ---------- Call Block: an auto-dialing session through the Prospects list ----------
   Dials a number, notices when you come back to the CRM after hanging up (the window regains focus),
   asks for the outcome, logs it exactly like the outcome buttons, then counts down and dials the next number:
   next owner on the building, then the next building in the list. Talking to someone pauses the block. */
const BLOCK = { on: false, start: 0, dials: 0, talks: 0, cur: null, away: false, paused: false, cd: null, tick: null, bar: null, sheet: false }
const fmtDur = ms => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}` }
function blockNextPhone() {
  const b = BCTX.b; if (!b || b.institutional) return null
  const people = bPeople(b).filter(r => ['New', 'Attempted'].includes(r.status))
    .sort((x, y) => (VER_ORDER[x.verified] ?? 2) - (VER_ORDER[y.verified] ?? 2))
  for (const r of people) {
    const phs = [...(r.prospect_phones || [])].sort((a, c) => phoneRank(a.status) - phoneRank(c.status))
    for (const ph of phs) if (!PHONE_BAD.includes(ph.status) && ph.status !== 'Do not call' && !calledToday(ph)) return { r, ph, b }
  }
  return null
}
function paintBlockBar(main, actions = []) {
  if (!BLOCK.on) { BLOCK.bar?.remove(); BLOCK.bar = null; return }
  if (!BLOCK.bar) { BLOCK.bar = el('div', { class: 'blockbar' }); document.body.append(BLOCK.bar) }
  BLOCK.bar.replaceChildren(
    el('div', { class: 'bb-stats' }, el('b', { text: 'Call block' }), el('span', { class: 'bb-clock', text: fmtDur(blockElapsed()) }),
      el('span', { text: `${BLOCK.dials} dial${BLOCK.dials === 1 ? '' : 's'}` }), el('span', { text: `${BLOCK.talks} talked` })),
    el('div', { class: 'bb-main' }, main),
    el('div', { class: 'bb-acts' }, actions,
      el('button', { class: 'btn small ghost', onclick: endBlock }, 'End')))
}
function startBlock() {
  if (!P.rows.length) return toast('No buildings in this list to call')
  Object.assign(BLOCK, { on: true, start: Date.now(), dials: 0, talks: 0, cur: null, away: false, paused: false, pausedAt: 0, pausedMs: 0 })
  clearInterval(BLOCK.tick); BLOCK.tick = setInterval(() => { const c = BLOCK.bar?.querySelector('.bb-clock'); if (c) c.textContent = fmtDur(blockElapsed()) }, 1000)
  const startId = BCTX.id && document.querySelector('.drawer') && P.rows.some(x => x.id === BCTX.id) ? BCTX.id : P.rows[0].id
  paintBlockBar('Starting…')
  openBuilding(startId).then(() => blockQueue())
}
function endBlock() {
  if (!BLOCK.on) return
  const msg = `Call block done · ${BLOCK.dials} dials · ${BLOCK.talks} talked · ${fmtDur(blockElapsed())}`
  { const sec = blockElapsed(); if (sec >= 3000) sb.from('call_time').insert({ kind: 'block', started_at: new Date(BLOCK.start).toISOString(), seconds: Math.round(sec / 1000), dials: BLOCK.dials }).then(({ error }) => { if (!error && KPI.time) { KPI.time.push({ kind: 'block', started_at: new Date(BLOCK.start).toISOString(), seconds: Math.round(sec / 1000) }); KIDX = null } }) }
  clearInterval(BLOCK.tick); clearInterval(BLOCK.cd); closeBlockSheet()
  Object.assign(BLOCK, { on: false, cur: null, paused: false }); paintBlockBar(); hideProspectTalking(); toast(msg)
}
// Block clock: time spent paused doesn't count
const blockElapsed = () => (BLOCK.paused && BLOCK.pausedAt ? BLOCK.pausedAt : Date.now()) - BLOCK.start - (BLOCK.pausedMs || 0)
function pauseBlock() { if (!BLOCK.paused) BLOCK.pausedAt = Date.now(); BLOCK.paused = true; clearInterval(BLOCK.cd); paintBlockBar('Paused', [el('button', { class: 'btn small primary', onclick: resumeBlock }, 'Resume')]) }
function resumeBlock() { if (BLOCK.paused && BLOCK.pausedAt) BLOCK.pausedMs = (BLOCK.pausedMs || 0) + Date.now() - BLOCK.pausedAt; BLOCK.pausedAt = 0; BLOCK.paused = false; blockQueue() }
// Find the next number (this card, else the next building) and dial it after a short countdown
function blockQueue(tries = 0) {
  if (!BLOCK.on || BLOCK.paused) return
  const nx = blockNextPhone()
  if (!nx) {
    if (tries < 5) return setTimeout(() => blockQueue(tries + 1), 700) // the next building may still be loading
    const i = P.rows.findIndex(x => x.id === BCTX.id), next = P.rows.slice(i + 1)[0]
    if (!next) { endBlock(); return }
    paintBlockBar('Next building…')
    return openBuilding(next.id).then(() => blockQueue())
  }
  let n = 2
  BLOCK.ready = nx
  const tick = () => paintBlockBar(el('span', null, 'Next: ', el('b', { text: nx.r.owner_name }), ' ', bAddrLink(nx.b), ` · ${nx.ph.phone} · dialing in ${n}…`),
    [el('button', { class: 'btn small primary', onclick: () => { clearInterval(BLOCK.cd); blockDial(nx) } }, 'Dial now'), el('button', { class: 'btn small', onclick: pauseBlock }, 'Pause')])
  const waitForKey = () => paintBlockBar(el('span', null, 'Next: ', el('b', { text: nx.r.owner_name }), ' ', bAddrLink(nx.b), ` · ${nx.ph.phone} · press `, el('kbd', { text: 'Enter' }), ' to dial'),
    [el('button', { class: 'btn small primary', onclick: () => blockDial(nx) }, 'Dial'), el('button', { class: 'btn small', onclick: pauseBlock }, 'Pause')])
  tick(); clearInterval(BLOCK.cd)
  BLOCK.cd = setInterval(() => {
    n--; if (n > 0) return tick()
    clearInterval(BLOCK.cd)
    // Always try to dial on its own; if Webex doesn't open (Chrome sometimes wants a click first), fall back to Enter / Dial
    blockDial(nx)
    setTimeout(() => {
      if (!(BLOCK.on && BLOCK.cur === nx && !BLOCK.away && !BLOCK.sheet && document.hasFocus())) return
      // Still on the CRM — Webex may not have opened. Keep the call as current (so hang-up still works) and offer a one-key retry
      BLOCK.ready = nx; BLOCK.retry = true
      paintBlockBar(el('span', null, 'Calling ', el('b', { text: nx.r.owner_name }), ' ', bAddrLink(nx.b), ` · ${nx.ph.phone} · Webex didn’t open? press `, el('kbd', { text: 'Enter' })),
        [el('button', { class: 'btn small primary', onclick: () => { BLOCK.dials--; blockDial(nx) } }, 'Dial'), el('button', { class: 'btn small', onclick: blockOutcome }, 'Hung up'), el('button', { class: 'btn small', onclick: pauseBlock }, 'Pause')])
    }, 3500)
  }, 1000)
}
function blockDial(nx) {
  if (!BLOCK.on) return
  if (nx.b && BCTX.id !== nx.b.id) { BLOCK.ready = null; clearInterval(BLOCK.cd); return blockQueue() } // screen moved on — re-check before dialing
  BLOCK.ready = null; BLOCK.retry = false; clearInterval(BLOCK.cd)
  BLOCK.cur = nx; BLOCK.dials++; BLOCK.away = false; BLOCK.dialedAt = Date.now(); BLOCK.backAt = 0
  document.querySelectorAll('.pphone.calling').forEach(n => n.classList.remove('calling'))
  ;[...document.querySelectorAll('.drawer .pphone a.tel')].find(a => a.getAttribute('href') === telHref(nx.ph.phone))?.closest('.pphone')?.classList.add('calling')
  location.href = telHref(nx.ph.phone)
  plArm(nx.ph)
  showProspectTalking(nx.r, nx.b)
  paintBlockBar(el('span', null, 'On call: ', el('b', { text: nx.r.owner_name }), ' ', bAddrLink(nx.b), ` · ${nx.ph.phone}`),
    [el('button', { class: 'btn small primary', onclick: blockOutcome }, 'Hung up'), el('button', { class: 'btn small', onclick: pauseBlock }, 'Pause')])
}
// Coming back to the CRM after the call = hung up
window.addEventListener('blur', () => { if (BLOCK.on && BLOCK.cur && !BLOCK.sheet) BLOCK.away = true })
const backFromCall = () => { if (BLOCK.on && BLOCK.cur && BLOCK.away && !BLOCK.sheet && document.visibilityState === 'visible') { BLOCK.away = false; BLOCK.backAt = Date.now(); setTimeout(blockOutcome, 150) } }
window.addEventListener('focus', backFromCall)
window.addEventListener('blur', () => { if (!BLOCK.on && SINGLE.cur && !BLOCK.sheet) SINGLE.away = true })
const backFromSingle = () => { if (!BLOCK.on && SINGLE.cur && SINGLE.away && !BLOCK.sheet && document.visibilityState === 'visible' && Date.now() - SINGLE.at > 4000) { SINGLE.away = false; SINGLE.backAt = Date.now(); setTimeout(() => blockOutcome(SINGLE.cur), 150) } }
window.addEventListener('focus', backFromSingle); document.addEventListener('visibilitychange', backFromSingle)
document.addEventListener('visibilitychange', backFromCall)
const BLOCK_OUTCOMES = [
  ['No answer', 'No answer', 'No answer'], ['Left VM', 'Left voicemail', 'Voicemail'], ['Owner VM', 'Left voicemail — owner’s number confirmed', 'Owner VM'],
  ['Wrong #', 'Wrong number', 'Wrong number'], ['Disconnected', 'Disconnected', 'Disconnected'], ['DNC', 'Asked not to be called', 'Do not call'],
]
function closeBlockSheet() { document.querySelector('.blocksheet')?.remove(); BLOCK.sheet = false }
// Single prospect call (not in a call block): tap a number, and when you come back to the CRM the same outcome card opens
const SINGLE = { cur: null, away: false, at: 0 }
function blockOutcome(single) {
  const inBlock = !single && BLOCK.on
  const cur = single || BLOCK.cur; if (!cur || BLOCK.sheet || (!single && !BLOCK.on)) return
  BLOCK.sheet = true
  const { r, ph } = cur
  const note = el('textarea', { class: 'bs-note', rows: 2, placeholder: 'Optional note — fills in from what you said on the call' , title: 'Saved only if you pick a spoke outcome, unless you type it yourself' })
  note.value = (BCTX.note && BCTX.note.value.trim()) || (PL.ph === ph.id ? plSummary() : '')
  if (BCTX.note?.dataset.typed && BCTX.note.value.trim()) note.dataset.typed = '1' // a note you typed yourself always saves
  const pick = async (outcome, status) => {
    closeBlockSheet()
    { const st = inBlock ? BLOCK.dialedAt : SINGLE.at, bk = inBlock ? BLOCK.backAt : SINGLE.backAt; logCallTime('call', st, bk && bk > st ? bk : Date.now(), { prospect_id: r.id }) }
    if (!inBlock) { SINGLE.cur = null; await recordAttempt(r, ph, outcome, status, note.dataset.typed ? note.value.trim() : ''); hideProspectTalking(); return }
    BLOCK.cur = null
    if (/^(wrong number|disconnected)/i.test(outcome)) BLOCK.dials = Math.max(0, BLOCK.dials - 1) // only working numbers count as dials
    paintBlockBar(`Logging ${outcome.toLowerCase()}…`)
    await recordAttempt(r, ph, outcome, status, note.dataset.typed ? note.value.trim() : '', { block: true })
    hideProspectTalking(); blockQueue()
  }
  const talked = fn => () => { closeBlockSheet(); if (inBlock) { BLOCK.cur = null; BLOCK.talks++; pauseBlock() } else SINGLE.cur = null; fn() }
  // Not hung up yet (hold, mute, checked another window) — close the card, keep listening, nothing logged
  const stillOn = () => { closeBlockSheet(); if (inBlock) BLOCK.away = false; else { SINGLE.away = false; SINGLE.at = Date.now() } }
  const live = setInterval(() => { if (!document.body.contains(note)) return clearInterval(live); if (!note.dataset.typed && PL.ph === ph.id) { const v = plSummary(); if (v) note.value = v } }, 1500)
  note.addEventListener('input', () => { note.dataset.typed = '1' })
  const btns = BLOCK_OUTCOMES.map(([label, outcome, status], i) => el('button', { class: 'bs-btn', onclick: () => pick(outcome, status) }, el('kbd', { text: i + 1 }), label))
  const sheet = el('div', { class: 'blocksheet' },
    el('div', { class: 'bs-card' },
      el('div', { class: 'bs-head' }, el('div', null, el('div', { class: 'eyebrow', text: 'How did it go?' }), el('h3', { text: r.owner_name }), bAddrLink(cur.b), el('div', { class: 'muted', text: `${ph.phone} · ${fmtDur(Date.now() - ((inBlock ? BLOCK.dialedAt : SINGLE.at) || Date.now()))}` })),
        el('button', { class: 'btn small primary', title: 'Close this and keep listening — nothing is logged', onclick: stillOn }, 'Still on the call')),
      el('div', { class: 'bs-grid' }, btns),
      el('div', { class: 'bs-talk' },
        el('button', { class: 'bs-btn talk', onclick: talked(() => openSpoke(r, ph)) }, el('kbd', { text: '7' }), 'Spoke (note)'),
        el('button', { class: 'bs-btn talk', onclick: talked(() => openConvert(r, ph)) }, el('kbd', { text: '8' }), 'Talked ✓ → contact'),
        el('button', { class: 'bs-btn talk', onclick: talked(() => openConvert(r, ph, { meeting: true })) }, el('kbd', { text: '9' }), 'Meeting set')),
      note,
      inBlock ? el('div', { class: 'bs-foot' },
        el('button', { class: 'btn small', onclick: () => { closeBlockSheet(); BLOCK.dials--; blockDial(cur) } }, 'Redial'),
        el('button', { class: 'btn small', onclick: () => { closeBlockSheet(); BLOCK.cur = null; pauseBlock() } }, 'Pause block'),
        el('span', { class: 'muted', text: 'Talking to someone pauses the block — hit Resume when you’re done.' }))
      : el('div', { class: 'bs-foot' },
        el('button', { class: 'btn small ghost', onclick: () => { closeBlockSheet(); SINGLE.cur = null; plStop(); hideProspectTalking() } }, 'Close without logging'),
        el('span', { class: 'muted', text: 'Notes fill in from what you said — edit before you pick.' }))))
  sheet.addEventListener('keydown', e => e.stopPropagation())
  document.body.append(sheet)
  note.addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur() })
  setTimeout(() => sheet.querySelector('.bs-btn')?.focus(), 30)
}
document.addEventListener('keydown', e => {
  if (BLOCK.on && BLOCK.ready && !BLOCK.sheet && e.key === 'Enter' && !e.target.closest?.('input,textarea')) { e.preventDefault(); if (BLOCK.retry) BLOCK.dials--; BLOCK.retry = false; blockDial(BLOCK.ready); return }
  if (!BLOCK.sheet || e.target.closest?.('input,textarea')) return
  const n = parseInt(e.key); if (!n) return
  const b = document.querySelectorAll('.blocksheet .bs-btn')[n - 1]; if (b) { e.preventDefault(); b.click() }
})
async function toggleInstitutional(b, btn) {
  if (btn) btn.disabled = true
  const v = !b.institutional
  const { error } = await sb.from('prospect_buildings').update({ institutional: v, updated_at: nowIso() }).eq('id', b.id)
  if (error) { toast(error.message); if (btn) btn.disabled = false; return }
  b.institutional = v
  pushUndo(v ? `institutional on ${bTitle(b)}` : `un-marking ${bTitle(b)}`, async () => { okq(await sb.from('prospect_buildings').update({ institutional: !v, updated_at: nowIso() }).eq('id', b.id)); b.institutional = !v })
  toast(v ? `${bTitle(b)} marked institutional — off your calling tabs` : `${bTitle(b)} is back in your calling tabs`)
  refreshProspects()
  if (v && BLOCK.on && BLOCK.cur?.b?.id === b.id) { /* finish this call normally; the block skips it after */ }
  if (BCTX.id === b.id) openBuilding(b.id, { back: true })
}
function buildingDetail(b) {
  const all = bPeople(b)
  // Hidden here: removed people, and anyone verified on another building but not on this one's LLC/county records
  const offHere = r => r.verified === 'Not on LLC/county' && r.status !== 'Converted' && (r.prospect_building_people || []).some(x => x.building_id !== b.id && ['County owner', 'LLC manager'].includes(x.verified))
  const hasLive = r => (r.prospect_phones || []).some(ph => !PHONE_BAD.includes(ph.status))
  // Owners whose numbers have all been dialed today drop below the ones you still need to call
  const doneToday = r => !['New', 'Attempted'].includes(r.status) || !(r.prospect_phones || []).some(ph => !PHONE_BAD.includes(ph.status) && !calledToday(ph))
  const people = all.filter(r => r.status !== 'Removed' && !offHere(r)).sort((x, y) => (x.status === 'Converted' ? -1 : 0) - (y.status === 'Converted' ? -1 : 0) || (hasLive(x) ? 0 : 1) - (hasLive(y) ? 0 : 1) || (doneToday(x) ? 1 : 0) - (doneToday(y) ? 1 : 0) || (VER_ORDER[x.verified] ?? 2) - (VER_ORDER[y.verified] ?? 2) || (x.own_rank ?? 2) - (y.own_rank ?? 2) || String(x.owner_name).localeCompare(String(y.owner_name)))
  const removed = all.filter(r => r.status === 'Removed' || offHere(r))
  const addr = [b.address, b.city, 'FL', b.zip].filter(Boolean).join(', ')
  const notes = el('textarea', { rows: 2, placeholder: 'Optional note for this attempt — fills in from what you say on the call', oninput: e => { e.target.dataset.typed = '1' } })
  if (PL.on || PL.finals.length) setTimeout(plFill, 0)
  BCTX.note = notes
  const calls = all.flatMap(r => (r.prospect_calls || []).map(c => ({ ...c, who: r.owner_name }))).sort((a, c) => String(c.called_at).localeCompare(String(a.called_at)))
  const ents = Array.isArray(b.entity_people) ? b.entity_people : []
  return el('div', null,
    el('div', { class: 'dhead' }, el('span', { class: 'bicon', text: '🏢' }), el('h2', { text: bTitle(b) })),
    el('div', { class: 'actions', style: 'margin-top:6px' },
      el('a', { href: mapsHref(addr), target: '_blank', rel: 'noopener', text: [b.property_name ? b.address : null, b.city, b.county ? b.county + ' County' : null].filter(Boolean).join(' · ') || addr }),
      paButton(b, { cls: 'btn small' }),
      el('button', { class: 'btn small' + (b.institutional ? ' on' : ''), title: b.institutional ? 'Put it back in your calling tabs' : 'Institutional owner — take it off your calling tabs and the call block', onclick: e => toggleInstitutional(b, e.currentTarget) }, b.institutional ? 'Institutional ✓ (undo)' : 'Mark institutional')),
    b.institutional ? el('div', { class: 'note-bar', text: 'Marked institutional — hidden from your calling tabs and call blocks. Find it under Prospects → Institutional.' }) : null,
    debtStrip(b),
    b.debt ? el('div', { class: 'seg btabs', style: 'margin:10px 0 2px' },
      [['call', 'Owners & calls'], ['debt', '🏦 Debt & loan']].map(([k, label]) => el('button', { class: BCTX.tab === k ? 'on' : '', 'data-btab': k, onclick: () => setBTab(k) }, label))) : null,
    b.debt ? el('div', { class: 'bpane' + (BCTX.tab === 'debt' ? '' : ' hidden'), 'data-pane': 'debt' }, debtDetail(b)) : null,
    el('div', { class: 'bpane' + (b.debt && BCTX.tab === 'debt' ? ' hidden' : ''), 'data-pane': 'call' },
    el('dl', { class: 'facts' },
      (b.product_type || b.use_desc || b.building_sf) ? [el('dt', { text: 'Building' }), el('dd', { text: [b.product_type || (b.use_desc ? b.use_desc.toLowerCase() : null), b.building_sf ? num(b.building_sf) + ' SF' : null, b.year_built ? 'built ' + b.year_built : null].filter(Boolean).join(' · ') })] : null,
      [el('dt', { text: 'County owner' }), el('dd', { text: b.owner_of_record || '—' })],
      b.owner_mailing ? [el('dt', { text: 'Owner mailing' }), el('dd', { text: b.owner_mailing })] : null,
      b.just_value ? [el('dt', { text: 'County value' }), el('dd', { text: money(b.just_value) })] : null,
      b.last_sale_date || b.last_sale_price ? [el('dt', { text: 'Last sale' }), el('dd', { text: [b.last_sale_date ? fmt(b.last_sale_date, LONG) : null, b.last_sale_price > 100 ? money(b.last_sale_price) : null].filter(Boolean).join(' · ') })] : null,
      b.parcel_id ? [el('dt', { text: 'Parcel' }), el('dd', { text: b.parcel_id })] : null),
    ents.length ? el('div', { class: 'card', style: 'padding:10px 12px;margin:10px 0;font-size:13px;line-height:1.5' },
      el('strong', { text: `On the ${b.owner_of_record || 'LLC'} filing (Sunbiz): ` }), ents.map(e => `${e.name}${e.title ? ' (' + e.title + ')' : ''}`).join(' · '),
      b.entity_checked_at ? el('span', { class: 'muted', text: ` · checked ${fmt(String(b.entity_checked_at).slice(0, 10))}` }) : null) : null,
    b.entity_info ? el('div', { class: 'card', style: 'padding:10px 12px;margin:10px 0;font-size:13px;line-height:1.45' }, el('strong', { text: 'Notes on ownership: ' }), b.entity_info) : null,
    pitchTip(),
    el('div', { class: 'section-title', text: `Owners & managers (${people.length})` }),
    people.length ? people.map(r => personBlock(r, b, notes)) : el('p', { class: 'muted', text: 'No owner contacts on this building yet — skip trace the LLC managers.' }),
    el('label', { class: 'f', style: 'margin-top:8px' }, 'Note (saved with the next outcome you tap)', notes),
    el('div', { class: 'actions', style: 'margin-top:12px' },
      el('button', { class: 'btn small', onclick: () => openProspectForm({ property_address: b.address, city: b.city, county: b.county, zip: b.zip, product_type: b.product_type, _building: b }) }, '+ Add an owner / manager'),
      removed.length ? el('button', { class: 'btn small ghost', onclick: () => { BCTX.showRemoved = !BCTX.showRemoved; openBuilding(b.id, { back: true }) } }, `${BCTX.showRemoved ? 'Hide' : 'Show'} removed (${removed.length})`) : null),
    BCTX.showRemoved && removed.length ? [el('div', { class: 'section-title', text: `Removed — not on the LLC or county records (${removed.length})` }),
      removed.map(r => el('div', { class: 'person removed' },
        el('div', { class: 'ph-head' }, el('b', { text: r.owner_name }), r.title ? el('span', { class: 'muted', text: r.title }) : null, verifyTag(r.verified)),
        el('div', { class: 'muted', style: 'font-size:12.5px', text: (r.prospect_phones || []).map(p => p.phone).join(' · ') || 'no numbers' }),
        el('button', { class: 'btn small', onclick: async e => { e.currentTarget.disabled = true; await sb.from('prospects').update({ status: r.attempts ? 'Attempted' : 'New', next_attempt_on: ymd(today()), updated_at: nowIso() }).eq('id', r.id); toast(`${r.owner_name} restored`); refreshProspects(); openBuilding(b.id, { back: true }) } }, 'Restore')))] : null,
    el('div', { class: 'actions', style: 'margin-top:16px' },
      el('button', { class: 'btn', disabled: !prevBuildingId(b.id), onclick: goPrevBuilding }, '← Previous building'),
      el('button', { class: 'btn', style: 'margin-left:auto', onclick: () => goNextProspect(null) }, 'Next building →')),
    calls.length ? [el('div', { class: 'section-title', text: `Attempts (${calls.length})` }),
      el('ul', { class: 'timeline' }, calls.map(c => el('li', null, el('div', { class: 'date', text: new Date(c.called_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) + ' · ' + c.who }), el('div', { class: 'txt', text: c.outcome + (c.notes ? ' — ' + c.notes : '') }))))] : null))
}
/* Debt & loan tab — the loan data from the Capitalize spreadsheet (prospect_buildings.debt), laid out like the sheet's columns */
function setBTab(k) {
  BCTX.tab = k
  document.querySelectorAll('.drawer [data-btab]').forEach(x => x.classList.toggle('on', x.dataset.btab === k))
  document.querySelectorAll('.drawer [data-pane]').forEach(x => x.classList.toggle('hidden', x.dataset.pane !== k))
}
const debtPct = (n, d = 2) => n == null || n === '' ? null : (Number(n) * 100).toFixed(d).replace(/\.?0+$/, '') + '%'
function debtTiming(m) {
  const d = parse(m); if (!d) return null
  const days = Math.round((d - today()) / 864e5), mo = Math.round(days / 30.44)
  const text = days < 0 ? `matured ${-days} day${days === -1 ? '' : 's'} ago` : days === 0 ? 'matures today' : days < 60 ? `in ${days} days` : `in ~${mo} months`
  return { days, mo, text, cls: days <= 90 ? 'hot' : days <= 180 ? 'warm' : '' }
}
function debtStrip(b) {
  const d = b.debt; if (!d) return null
  const t = debtTiming(d.m)
  return el('div', { class: 'debt-strip ' + (t?.cls || ''), title: 'Open the Debt & loan tab', onclick: () => setBTab('debt') },
    el('b', { text: `🏦 Debt matures ${fmt(d.m, { month: 'short', day: 'numeric', year: 'numeric' })}` }),
    t ? el('span', { text: ` (${t.text})` }) : null,
    el('div', { class: 'muted', text: [d.amt ? moneyShort(d.amt) + ' mortgage' : null, d.l, d.r ? debtPct(d.r) : null, d.ltv ? debtPct(d.ltv, 0) + ' LTV' : null].filter(Boolean).join(' · ') }))
}
function debtDetail(b) {
  const d = b.debt || {}
  const t = debtTiming(d.m)
  const row = (label, v) => v == null || v === '' ? null : [el('dt', { text: label }), el('dd', null, v)]
  const od = parse(d.od), yrs = od ? ((today() - od) / (365.25 * 864e5)) : null
  const hist = s => s ? el('ul', { class: 'debt-hist' }, String(s).split(/;\s*/).filter(Boolean).map(x => el('li', { text: x.trim() }))) : null
  return el('div', null,
    el('div', { class: 'debt-big ' + (t?.cls || '') },
      el('div', { class: 'muted', style: 'font-size:12px;text-transform:uppercase;letter-spacing:.04em', text: 'Maturity date' }),
      el('div', { style: 'font-size:22px;font-weight:700', text: fmt(d.m, LONG) }),
      t ? el('div', { text: t.days < 0 ? t.text : `${t.days} days · ~${t.mo || '<1'} month${t.mo === 1 ? '' : 's'} to maturity` }) : null),
    el('div', { class: 'section-title', text: 'Loan' }),
    el('dl', { class: 'facts' },
      row('Lender', d.l), row('Lender type', d.lt), row('Loan purpose', d.lp),
      row('Mortgage amount', d.amt != null ? money(d.amt) : null), row('Interest rate', debtPct(d.r)), row('LTV', debtPct(d.ltv, 1)),
      row('Origination', d.od ? fmt(d.od, { month: 'short', day: 'numeric', year: 'numeric' }) + (yrs != null ? ` · ${yrs.toFixed(1)} yrs ago` : '') : null),
      row('Maturity', d.m ? fmt(d.m, { month: 'short', day: 'numeric', year: 'numeric' }) : null), row('Est. term', d.t),
      row('Mortgage doc #', d.doc), row('Portfolio loan', d.pl)),
    el('div', { class: 'section-title', text: 'Purchase & ownership' }),
    el('dl', { class: 'facts' },
      row('Owner / borrower', d.o), row('Seller', d.sel), row('Sale amount', d.sa != null ? money(d.sa) : null),
      row('Tenant', d.tn), row('Office subtype', d.os), row('Land use', d.lu)),
    d.pm ? [el('div', { class: 'section-title', text: 'Prior mortgages' }), hist(d.pm)] : null,
    d.h ? [el('div', { class: 'section-title', text: 'Sale / transfer history' }), hist(d.h)] : null,
    el('div', { class: 'actions', style: 'margin-top:12px' },
      d.cap ? el('a', { class: 'btn small', href: 'https://www.capitalize.io/dashboard/loans/' + d.cap, target: '_blank', rel: 'noopener', text: 'Open loan in Capitalize ↗' }) : null,
      el('button', { class: 'btn small', onclick: () => setBTab('call') }, '← Back to owners & calls')),
    d.src ? el('p', { class: 'muted', style: 'font-size:12px;margin-top:10px', text: 'Source: ' + d.src }) : null)
}
// One owner/manager on a building: their name, how they check out, and their numbers right underneath
const calledToday = ph => !!ph.last_called_at && ymd(new Date(ph.last_called_at)) === ymd(today())
function personBlock(r, b, notes) {
  // Numbers still to dial today first; ones you already called today sink below them
  const phones = [...(r.prospect_phones || [])].sort((a, c) => (calledToday(a) ? 1 : 0) - (calledToday(c) ? 1 : 0) || phoneRank(a.status) - phoneRank(c.status))
  const newPhone = el('input', { type: 'tel', placeholder: 'Add a number' })
  const others = (r.prospect_building_people || []).filter(x => x.building_id !== b.id).length
  const fuBox = prospectFollowUp(r)
  if (!(r.callback_note || r.callback_time)) fuBox.classList.add('hidden')
  const phoneRow = ph => {
    const act = (label, outcome, statusTo) => el('button', { class: 'btn small' + (ph.status === statusTo ? ' on' : ''), onclick: e => { e.target.disabled = true; recordAttempt(r, ph, outcome, statusTo, notes.value.trim()) } }, label)
    const lastNote = (r.prospect_calls || []).filter(c => c.phone_id === ph.id && c.notes).sort((a, c) => String(c.called_at).localeCompare(String(a.called_at)))[0]
    return el('div', { class: 'pphone' + (PHONE_BAD.includes(ph.status) ? ' dead' : '') },
      el('div', { class: 'pp-top' },
        el('a', { class: 'tel', href: telHref(ph.phone), onclick: () => { plArm(ph); const who = BCTX.b ? bPeople(BCTX.b).find(x => (x.prospect_phones || []).some(y => y.id === ph.id)) : null; showProspectTalking(who, BCTX.b); if (!BLOCK.on && who) Object.assign(SINGLE, { cur: { r: who, ph, b: BCTX.b }, away: false, at: Date.now(), backAt: 0 }) }, text: ph.phone }),
        ph.phone_type ? el('span', { class: 'muted', text: ph.phone_type }) : null,
        el('span', { class: 'ptag ' + slug(ph.status), text: ph.status }),
        ph.attempts ? el('span', { class: 'muted', style: 'font-size:12px', text: `${ph.attempts}×${ph.last_called_at ? ' · last ' + fmt(ph.last_called_at.slice(0, 10)) : ''}` }) : null),
      lastNote ? el('div', { class: 'pp-note', text: `📝 ${fmt(String(lastNote.called_at).slice(0, 10))}: ${lastNote.notes}` }) : null,
      r.status === 'Converted' ? null : el('div', { class: 'pp-acts' },
        act('No answer', 'No answer', 'No answer'), act('Left VM', 'Left voicemail', 'Voicemail'),
        el('button', { class: 'btn small vmok' + (ph.status === 'Owner VM' ? ' on' : ''), title: 'Left a voicemail and the greeting confirmed it’s the owner — parks this as a good number', onclick: e => { e.target.disabled = true; recordAttempt(r, ph, 'Left voicemail — owner’s number confirmed', 'Owner VM', notes.value.trim()) } }, 'VM ✓ owner’s #'),
        act('Wrong #', 'Wrong number', 'Wrong number'), act('Disconnected', 'Disconnected', 'Disconnected'),
        act('DNC', 'Asked not to be called', 'Do not call'),
        el('button', { class: 'btn small', title: 'Someone picked up — the owner or someone else. Log it with a note and set a follow-up', onclick: () => openSpoke(r, ph) }, 'Spoke (note)'),
        ph.status !== 'Untested' || (r.prospect_calls || []).some(c => c.phone_id === ph.id) ? el('button', { class: 'btn small ghost', title: 'Tapped the wrong button? Removes that last dial from your log and KPIs and puts the number back', onclick: e => { e.target.disabled = true; resetPhone(r, ph) } }, '↺ Undo') : null,
        el('button', { class: 'btn small primary', onclick: () => openConvert(r, ph) }, 'Talked ✓'),
        el('button', { class: 'btn small primary', onclick: () => openConvert(r, ph, { meeting: true }) }, '📅 Meeting set')))
  }
  return el('div', { class: 'person' + (r.status === 'Converted' ? ' converted' : '') },
    el('div', { class: 'ph-head' },
      r.priority ? el('span', { class: 'pri ' + r.priority, text: priTxt(r.priority), title: priName(r.priority) }) : null,
      el('b', { class: 'pname', text: r.owner_name }),
      r.title || r.role ? el('span', { class: 'muted', text: r.title || r.role }) : null,
      verifyTag(r.verified),
      el('span', { class: 'ptag ' + slug(r.status), text: r.status === 'Converted' ? 'Contact' : r.status }),
      others ? el('span', { class: 'tag', title: 'This person is also on other buildings in your list', text: `+${others} other bldg` }) : null),
    r.company || r.email || r.mailing_address ? el('div', { class: 'muted', style: 'font-size:12.5px;margin-top:2px', text: [r.company, r.email, r.mailing_address ? [r.mailing_address, r.mailing_city, r.mailing_state, r.mailing_zip].filter(Boolean).join(', ') : null].filter(Boolean).join(' · ') }) : null,
    r.callback_note || r.callback_time ? el('div', { class: 'nextcall' }, el('span', { class: 'muted', text: 'Follow-up' }), el('b', { text: fmt(r.next_attempt_on, LONG) + (r.callback_time ? ' · ' + fmtTime(r.callback_time) : '') }), r.callback_note ? el('div', { text: r.callback_note }) : null) : null,
    r.status === 'Converted' && r.converted_contact_id ? el('button', { class: 'btn small primary', style: 'margin:6px 0', onclick: () => openContact(r.converted_contact_id) }, 'Open contact card →') : null,
    r.status === 'Converted' ? null : el('div', { class: 'actions', style: 'margin:6px 0 2px' },
      el('span', { class: 'muted', style: 'font-size:12.5px', text: 'Tag:' }),
      PRIS.map(p => el('button', { class: 'chip pri-chip' + (r.priority === p ? ' on' : ''), title: r.priority === p ? 'Remove tag' : `Tag as ${priName(p)}`, onclick: async e => {
        e.currentTarget.disabled = true
        const v = r.priority === p ? null : p, was = r.priority || null
        // Tagging an owner A / B / C makes them a contact (so they're in your contacts, meetings dropdown and follow-ups)
        if (v && v !== 'M') {
          try {
            const id = await convertProspect(r, null, { priority: v, tagOnly: true, convNote: `Note: tagged ${v} from the prospect list`,
              next: ymd(addCadence(today(), v)), nextNote: 'Follow up — tagged ' + v + ' from prospecting' })
            pushUndo(`adding ${r.owner_name} to contacts`, async () => {
              okq(await sb.from('conversations').delete().eq('contact_id', id))
              okq(await sb.from('properties').delete().eq('contact_id', id))
              okq(await sb.from('contacts').delete().eq('id', id))
              okq(await sb.from('prospects').update({ status: r.status, converted_contact_id: null, priority: was, updated_at: nowIso() }).eq('id', r.id))
              await Promise.all([loadTable('contacts'), loadTable('conversations'), loadTable('properties')])
            })
          } catch (x) { toast(x.message || String(x)); e.currentTarget.disabled = false }
          return
        }
        const { error } = await sb.from('prospects').update({ priority: v, updated_at: nowIso() }).eq('id', r.id)
        if (error) { toast(error.message); return }
        pushUndo(`${r.owner_name}’s tag`, async () => { okq(await sb.from('prospects').update({ priority: was, updated_at: nowIso() }).eq('id', r.id)); r.priority = was })
        r.priority = v
        await openProspect(r.id); refreshProspects()
        toast(v ? `${r.owner_name} tagged ${priName(v)}` : 'Tag removed')
      } }, p === 'M' ? 'On market' : p))),
    phones.length ? phones.map(phoneRow) : el('p', { class: 'muted', style: 'margin:6px 0', text: 'No numbers — skip trace this person.' }),
    r.status === 'Converted' ? null : [
      el('div', { class: 'doc-add', style: 'grid-template-columns:1fr auto;margin-top:8px' }, newPhone,
        el('button', { class: 'btn small', onclick: async () => {
          const v = newPhone.value.trim(); if (v.replace(/\D/g, '').length < 7) return
          const { error } = await sb.from('prospect_phones').insert({ prospect_id: r.id, phone: fmtPhone(v) })
          if (error) { toast(error.message); return }
          if (r.status === 'Bad data') await sb.from('prospects').update({ status: r.attempts ? 'Attempted' : 'New', next_attempt_on: ymd(today()), updated_at: nowIso() }).eq('id', r.id)
          openProspect(r.id); refreshProspects()
        } }, 'Add number')),
      fuBox,
      el('div', { class: 'actions', style: 'margin-top:8px' },
        el('button', { class: 'btn small primary', onclick: () => openConvert(r, null, { meeting: true }) }, '📅 Meeting set'),
        el('button', { class: 'btn small', onclick: () => openConvert(r, null) }, 'Talked (other number)'),
        el('button', { class: 'btn small', onclick: () => { fuBox.classList.remove('hidden'); fuBox.scrollIntoView({ behavior: 'smooth', block: 'center' }); fuBox.querySelector('input[type=date]')?.focus() } }, '📅 Follow-up'),
        el('button', { class: 'btn small', onclick: () => setProspectStatus(r, 'Not interested', 'Reached — not interested') }, 'Not interested'),
        el('button', { class: 'btn small', onclick: () => setProspectStatus(r, 'Do not call', 'Do not call') }, 'Do not call'),
        el('button', { class: 'btn small ghost', onclick: () => openProspectForm(r) }, 'Edit'),
        el('button', { class: 'btn small danger', onclick: e => deleteProspect(r, e.currentTarget) }, 'Delete'))])
}

async function recordAttempt(r, ph, outcome, phoneStatus, note, opts = {}) {
  // The call transcriber only saves notes for calls you mark as spoke — voicemails / no answers / bad numbers log just the outcome
  const spoke = /^(spoke|reached|talked)/i.test(outcome)
  const autoNote = BCTX.note && !BCTX.note.dataset.typed ? BCTX.note.value.trim() : null
  if (!spoke && note && (note === autoNote || (PL.ph === ph.id && note === plSummary()))) note = ''
  if (!note && spoke && PL.ph === ph.id) note = plSummary()
  if (!spoke && BCTX.note && !BCTX.note.dataset.typed) BCTX.note.value = ''
  if (PL.ph === ph.id || PL.armed === ph.id) { plStop(); PL.finals = []; PL.interim = ''; PL.ph = null; PL.armed = null }
  if (!BLOCK.on) { hideProspectTalking(); if (SINGLE.cur?.ph?.id === ph.id) { if (!BLOCK.sheet) logCallTime('call', SINGLE.at, SINGLE.backAt > SINGLE.at ? SINGLE.backAt : Date.now(), { prospect_id: r.id }); SINGLE.cur = null } }
  const now = nowIso(), T = today()
  const phones = (r.prospect_phones || []).map(x => x.id === ph.id ? { ...x, status: phoneStatus, last_called_at: now } : x)
  const liveLeft = phones.filter(x => !PHONE_BAD.includes(x.status))
  const attempts = (r.attempts || 0) + 1
  let status = 'Attempted', next = ymd(addBusinessDays(T, /^Left voicemail/.test(outcome) ? 2 : 1))
  if (!liveLeft.length) { status = phones.every(x => x.status === 'Do not call') ? 'Do not call' : 'Bad data'; next = null }
  else if (attempts >= 6) next = ymd(addBusinessDays(T, 20)) // after 6 tries, cool off ~a month
  const prevP = { status: r.status, attempts: r.attempts || 0, last_attempt_at: r.last_attempt_at || null, next_attempt_on: r.next_attempt_on || null, callback_time: r.callback_time || null, callback_note: r.callback_note || null }
  const prevPh = { status: ph.status, attempts: ph.attempts || 0, last_called_at: ph.last_called_at || null }
  const res = await Promise.all([
    sb.from('prospect_phones').update({ status: phoneStatus, attempts: (ph.attempts || 0) + 1, last_called_at: now }).eq('id', ph.id),
    sb.from('prospect_calls').insert({ prospect_id: r.id, phone_id: ph.id, outcome: `${outcome} (${ph.phone})`, notes: note || null }).select('id').single(),
    sb.from('prospects').update({ status, attempts, last_attempt_at: now, next_attempt_on: next, callback_time: null, callback_note: null, updated_at: now }).eq('id', r.id),
  ])
  const err = res.find(x => x.error); if (err) { toast(err.error.message); return }
  const callId = res[1].data?.id
  pushUndo(`${outcome} on ${ph.phone} (${r.owner_name})`, async () => {
    if (callId) okq(await sb.from('prospect_calls').delete().eq('id', callId))
    okq(await sb.from('prospect_phones').update(prevPh).eq('id', ph.id))
    okq(await sb.from('prospects').update({ ...prevP, updated_at: nowIso() }).eq('id', r.id))
    if (KPI.calls) KPI.calls = KPI.calls.filter(c => c.id !== callId)
  })
  const msg = status === 'Bad data' ? 'No live numbers left — moved to the skip-trace list' : status === 'Do not call' ? 'Marked do not call' : `${outcome} logged · back in the queue after owners you haven’t called`
  // In a call block the block decides what to dial next — just reload this building so it sees the number as called
  // Logged from the drawer buttons during a block call → same as the block card: log, then let the block dial the next number
  const fromDrawerInBlock = !opts.block && BLOCK.on && BLOCK.cur?.ph?.id === ph.id
  if (opts.block || fromDrawerInBlock) {
    toast(msg); refreshProspects(); if (BCTX.id) await openBuilding(BCTX.id, { back: true })
    if (fromDrawerInBlock && /^(wrong number|disconnected)/i.test(outcome)) BLOCK.dials = Math.max(0, BLOCK.dials - 1)
    if (fromDrawerInBlock) { logCallTime('call', BLOCK.dialedAt, BLOCK.backAt > BLOCK.dialedAt ? BLOCK.backAt : Date.now(), { prospect_id: r.id }); closeBlockSheet(); BLOCK.cur = null; hideProspectTalking(); blockQueue() }
    return
  }
  // Every number for every owner on this building tried today (or dead)? Move straight to the next building.
  const todayStr = ymd(T)
  const tried = x => PHONE_BAD.includes(x.status) || (x.last_called_at && ymd(new Date(x.last_called_at)) === todayStr)
  const others = BCTX.b ? bPeople(BCTX.b).filter(x => x.id !== r.id && ['New', 'Attempted'].includes(x.status)) : []
  const cardDone = phones.every(tried) && others.every(o => (o.prospect_phones || []).every(tried))
  if (cardDone) return goNextProspect(r, msg)
  const personDone = phones.every(tried)
  const nextUp = personDone ? others.find(o => (o.prospect_phones || []).some(x => !tried(x))) : null
  toast(nextUp ? `${msg} · next up: ${nextUp.owner_name}` : msg); refreshProspects()
  await openProspect(r.id)
  if (nextUp) document.querySelector('.drawer .person:not(.converted)')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
// Open the building that comes after the current one in the list (captured before the list refreshes)
async function goNextProspect(r, msg) {
  const cur = BCTX.id
  const i = P.rows.findIndex(x => x.id === cur)
  const next = P.rows.slice(i + 1).find(x => x.id !== cur) || P.rows.find(x => x.id !== cur)
  await refreshProspects()
  if (next) { toast((msg ? msg + ' · ' : '') + `Next: ${bTitle(next)}`); openBuilding(next.id) }
  else { toast((msg ? msg + ' · ' : '') + 'That was the last building on this page'); closeDrawer() }
}
// Undo the last tap on a number: deletes that dial from the log (so KPIs drop it) and puts the number back the way it was
const OUTCOME_STATUS = [[/^No answer/, 'No answer'], [/^Left voicemail — owner/, 'Owner VM'], [/^Left voicemail/, 'Voicemail'], [/^Wrong number/, 'Wrong number'], [/^Disconnected/, 'Disconnected'], [/^Asked not to be called/, 'Do not call'], [/^(Spoke|Reached|Talked)/, 'Good']]
async function resetPhone(r, ph) {
  const now = nowIso()
  const mine = (r.prospect_calls || []).filter(c => c.phone_id === ph.id && !/^Undo/.test(c.outcome || '')).sort((a, c) => String(c.called_at).localeCompare(String(a.called_at)))
  const last = mine[0], prev = mine[1]
  const back = prev ? (OUTCOME_STATUS.find(([re]) => re.test(prev.outcome || ''))?.[1] || 'Untested') : 'Untested'
  const res = await Promise.all([
    last ? sb.from('prospect_calls').delete().eq('id', last.id) : Promise.resolve({}),
    sb.from('prospect_phones').update({ status: back, attempts: Math.max(0, (ph.attempts || 1) - 1), last_called_at: prev ? prev.called_at : null }).eq('id', ph.id),
    sb.from('prospects').update({ attempts: Math.max(0, (r.attempts || 1) - (last ? 1 : 0)), status: ['Bad data', 'Do not call'].includes(r.status) || !r.attempts ? (r.attempts > 1 ? 'Attempted' : 'New') : r.status, next_attempt_on: ymd(today()), updated_at: now }).eq('id', r.id),
  ])
  const err = res.find(x => x.error); if (err) { toast(err.error.message); return }
  if (last && KPI.calls) KPI.calls = KPI.calls.filter(c => c.id !== last.id)
  toast(last ? `Undone — “${String(last.outcome).replace(/ \(.*\)$/, '')}” removed from your log and KPIs · ${ph.phone} is ${back}` : `${ph.phone} is back in play`)
  await openProspect(r.id); refreshProspects()
}
async function setProspectStatus(r, status, outcome) {
  const now = nowIso()
  const prevP = { status: r.status, next_attempt_on: r.next_attempt_on || null, last_attempt_at: r.last_attempt_at || null }
  const { data: ins } = await sb.from('prospect_calls').insert({ prospect_id: r.id, outcome }).select('id').single()
  pushUndo(`${status} for ${r.owner_name}`, async () => {
    if (ins?.id) okq(await sb.from('prospect_calls').delete().eq('id', ins.id))
    okq(await sb.from('prospects').update({ ...prevP, updated_at: nowIso() }).eq('id', r.id))
  })
  const { error } = await sb.from('prospects').update({ status, next_attempt_on: null, last_attempt_at: now, updated_at: now }).eq('id', r.id)
  if (error) { toast(error.message); return }
  // Co-owners on this building still to call? Stay on the building; otherwise move on
  const left = BCTX.b ? bPeople(BCTX.b).filter(x => x.id !== r.id && ['New', 'Attempted'].includes(x.status)) : []
  if (left.length) { toast(`${r.owner_name}: ${status}`); refreshProspects(); openBuilding(BCTX.id, { back: true }) }
  else goNextProspect(r, `${r.owner_name}: ${status}`)
}

/* Talked → becomes a real contact */
function openConvert(r, ph, { meeting } = {}) {
  const T = today()
  const defPri = r.priority || (meeting ? 'A' : 'B')
  const pri = el('select', null, PRIS.map(p => el('option', { value: p, text: `${priName(p)} — ${CADENCE[p].label}`, selected: p === defPri })))
  const mDate = el('input', { type: 'date', value: ymd(addBusinessDays(T, 2)) })
  const mTime = el('input', { type: 'time', value: '10:00' })
  // Buildings this person is tied to — the one on screen first; a meeting is linked to the one you pick
  const myB = [BCTX.b && bPeople(BCTX.b).some(x => x.id === r.id) ? BCTX.id : null, ...(r.prospect_building_people || []).map(x => x.building_id)].filter((v, i, a) => v && a.indexOf(v) === i)
  const curB = BCTX.b && BCTX.id === myB[0] ? BCTX.b : null
  const about = el('select', null, myB.map((bid, i) => el('option', { value: bid, text: bid === BCTX.id && curB ? bTitle(curB) : `Building #${i + 1}`, selected: i === 0 })))
  if (myB.length > 1) sb.from('prospect_buildings').select('id,address,property_name,city').in('id', myB).then(({ data }) => { for (const o of about.options) { const x = (data || []).find(d => String(d.id) === o.value); if (x) o.textContent = [bTitle(x), x.city].filter(Boolean).join(', ') } })
  const mWhere = el('input', { placeholder: 'At the property, their office, Zoom…', value: meeting ? 'At the property — ' + ((curB && curB.address) || r.property_address || '') : '' })
  about.onchange = async () => { if (!meeting) return; const { data } = await sb.from('prospect_buildings').select('address').eq('id', about.value).single(); if (data && /^At the property/.test(mWhere.value)) mWhere.value = 'At the property — ' + data.address }
  const meetWhen = () => `${fmt(mDate.value, { weekday: 'short', month: 'short', day: 'numeric' })}${mTime.value ? ' at ' + fmtTime(mTime.value) : ''}${mWhere.value.trim() ? ' — ' + mWhere.value.trim() : ''}`
  const type = el('select', null, TYPES.map(t => el('option', { value: t, text: t, selected: t === 'Seller' })))
  const notes = el('textarea', { rows: 4, placeholder: 'What did you talk about?' })
  const hasFu = !!(r.callback_note || r.callback_time) && r.next_attempt_on >= ymd(T)
  const next = el('input', { type: 'date', value: hasFu ? r.next_attempt_on : ymd(addCadence(T, defPri)) })
  pri.onchange = () => { next.value = ymd(addCadence(T, pri.value)) }
  const nextTime = el('input', { type: 'time', value: hasFu && r.callback_time ? String(r.callback_time).slice(0, 5) : '' })
  const nextNote = el('input', { placeholder: 'Next step', value: hasFu ? r.callback_note || '' : '' })
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary', type: 'submit' }, meeting ? 'Save meeting' : 'Save as contact')
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault()
    if (meeting && !mDate.value) { err.textContent = 'Pick the meeting date.'; return }
    if (!meeting && !notes.value.trim()) { err.textContent = 'Add a note about the conversation.'; return }
    const convNote = meeting ? 'Meeting set for ' + meetWhen() + (notes.value.trim() ? ' — ' + notes.value.trim() : '') : notes.value.trim()
    save.disabled = true
    try {
      await convertProspect(r, ph, { meeting, priority: pri.value, type: type.value, convNote, aboutId: about.value, myB,
        next: meeting ? mDate.value : next.value || null, nextTime: meeting ? mTime.value || null : nextTime.value || null,
        nextNote: meeting ? 'MEETING ' + meetWhen() : nextNote.value.trim() || null, meetWhen: meeting ? meetWhen() : null })
    } catch (x) { err.textContent = x.message || String(x); save.disabled = false }
  } },
    el('h2', { text: (meeting ? '📅 Meeting set with ' : 'Talked to ') + r.owner_name }),
    el('p', { class: 'muted', text: (meeting ? 'They become a contact, the meeting goes on your calendar and counts in your KPIs, and the building moves to the Meeting stage.' : 'They move into your contacts with a priority and cadence.') + (myB.length > 1 ? ` All ${myB.length} of their buildings go on their contact card.` : '') + ' Anyone else on the building stays callable and shows on their card as a co-owner.' }),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Priority', pri), el('label', { class: 'f' }, 'Type', type)),
    myB.length > 1 ? el('label', { class: 'f' }, meeting ? 'Meeting is about' : 'Talked about', about) : null,
    meeting ? [el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Meeting date', mDate), el('label', { class: 'f' }, 'Time', mTime)), el('label', { class: 'f' }, 'Where', mWhere)] : null,
    el('label', { class: 'f' }, meeting ? 'Notes from the call (optional)' : 'Notes from the call', notes),
    meeting ? null : [el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Next follow-up', next), el('label', { class: 'f' }, 'Time (blank = first call block)', nextTime)),
      el('label', { class: 'f' }, 'Next step', nextNote)],
    err, el('div', { class: 'actions' }, save, el('button', { class: 'btn', type: 'button', onclick: () => openProspect(r.id) }, 'Cancel')))
  DRAWER.kind = null
  showDrawer(form)
  notes.focus()
}
// Buildings a prospect is tied to — the one on screen first
function personBuildings(r) {
  return [BCTX.b && bPeople(BCTX.b).some(x => x.id === r.id) ? BCTX.id : null, ...(r.prospect_building_people || []).map(x => x.building_id)].filter((v, i, a) => v && a.indexOf(v) === i)
}
// Turn a prospect into a contact: one card, every building they own on it, the conversation logged, follow-up set
async function convertProspect(r, ph, { meeting, priority, type = 'Seller', convNote, aboutId, myB, next, nextTime, nextNote, meetWhen, tagOnly }) {
  const T = today()
  myB = myB || personBuildings(r)
  aboutId = aboutId || myB[0]
  const base = slug(r.owner_name)
  const { data: taken } = await sb.from('contacts').select('id').like('id', base + '%')
  const used = new Set((taken || []).map(x => x.id)); let id = base, n = 2
  while (used.has(id)) id = base + '-' + n++
  const goodPhone = ph || (r.prospect_phones || []).find(x => !PHONE_BAD.includes(x.status))
  const aq = r.property_address ? [r.property_address, r.city, 'FL', r.zip].filter(Boolean).join(', ') : null
  const contact = { id, name: r.owner_name, company: r.company, priority, // tagged/converted prospects keep their tag as priority contact_type: type, phone: goodPhone?.phone || null, email: r.email,
    address: r.property_address, address_query: aq, city: r.city, county: r.county, lat: r.lat, lng: r.lng, parcel_id: r.parcel_id,
    next_follow_up: next || null, next_time: nextTime || null, next_note: nextNote || null, last_contact: ymd(T),
    notes: [r.mailing_address ? 'Mailing: ' + [r.mailing_address, r.mailing_city, r.mailing_state, r.mailing_zip].filter(Boolean).join(', ') : null, r.notes, 'Converted from prospect list' + (r.source ? ` (${r.source})` : '')].filter(Boolean).join('\n') }
  const { error: e1 } = await sb.from('contacts').insert(contact); if (e1) throw e1
  // Every building this person owns goes on their one contact card; the one you're discussing moves along the pipeline
  const { data: blds } = myB.length ? await sb.from('prospect_buildings').select('*').in('id', myB) : { data: [] }
  let aboutPropId = null
  for (const bid of myB) {
    const x = (blds || []).find(d => d.id === bid); if (!x) continue
    const isAbout = String(bid) === String(aboutId)
    const { data: pr } = await sb.from('properties').insert({ contact_id: id, name: x.property_name || null, address: x.address, address_query: [x.address, x.city, 'FL', x.zip].filter(Boolean).join(', '), city: x.city, county: x.county, lat: x.lat, lng: x.lng,
      parcel_id: x.parcel_id, product_type: x.product_type, building_sf: x.building_sf, year_built: x.year_built, just_value: x.just_value, owner_of_record: x.owner_of_record, owner_mailing: x.owner_mailing, pa_link: x.pa_link, use_code: x.use_code,
      stage: isAbout ? (meeting ? 'Meeting' : 'Contacted') : 'Contacted', stage_updated_at: nowIso() }).select('id').single()
    if (isAbout && pr) aboutPropId = pr.id
  }
  if (!myB.length && r.property_address) await sb.from('properties').insert({ contact_id: id, address: r.property_address, address_query: aq, city: r.city, county: r.county, lat: r.lat, lng: r.lng, parcel_id: r.parcel_id, product_type: r.product_type, building_sf: r.building_sf, year_built: r.year_built, stage: meeting ? 'Meeting' : 'Contacted', stage_updated_at: nowIso() })
  const { error: e2 } = await sb.from('conversations').insert({ contact_id: id, talked_on: ymd(T), notes: convNote, property_id: aboutPropId }); if (e2) throw e2
  if (ph) await sb.from('prospect_phones').update({ status: 'Good', attempts: (ph.attempts || 0) + 1, last_called_at: nowIso() }).eq('id', ph.id)
  if (tagOnly) { // just a tag — not a call, so nothing goes in your dial log / KPIs
    await sb.from('prospects').update({ status: 'Converted', priority, converted_contact_id: id, next_attempt_on: null, callback_time: null, callback_note: null, updated_at: nowIso() }).eq('id', r.id)
    await Promise.all([loadTable('contacts'), loadTable('conversations'), loadTable('properties')])
    refreshProspects(); locateMissing()
    if (BCTX.id) openBuilding(BCTX.id, { back: true })
    toast(`${r.owner_name} tagged ${priority} — added to your contacts · follow up ${fmt(next, { weekday: 'short', month: 'short', day: 'numeric' })}`)
    return id
  }
  await sb.from('prospect_calls').insert({ prospect_id: r.id, phone_id: ph?.id || null, outcome: meeting ? `Reached — meeting set → contact (${priority})${ph ? ' (' + ph.phone + ')' : ''}` : `Talked → contact (${priority})${ph ? ' (' + ph.phone + ')' : ''}`, notes: convNote })
  await sb.from('prospects').update({ status: 'Converted', converted_contact_id: id, next_attempt_on: null, callback_time: null, callback_note: null, last_attempt_at: nowIso(), attempts: (r.attempts || 0) + 1, updated_at: nowIso() }).eq('id', r.id)
  await Promise.all([loadTable('contacts'), loadTable('conversations'), loadTable('properties')])
  refreshProspects(); openContact(id); locateMissing()
  toast(meeting ? `Meeting set with ${r.owner_name} · ${meetWhen}` : `${r.owner_name} added to your contacts (${priority})${next ? ' · follow up ' + fmt(next, { weekday: 'short', month: 'short', day: 'numeric' }) : ''}`)
  return id
}

/* "Spoke" on a number — owner (→ contact with a follow-up) or someone else (stays a prospect, optional follow-up). Never skips you to the next building. */
function openSpoke(r, ph) {
  const T = today()
  let who = 'owner'
  const defPri = r.priority || 'B'
  const notes = el('textarea', { rows: 4, placeholder: 'What did they say?', value: (BCTX.note && BCTX.note.value.trim()) || '' })
  const pri = el('select', null, PRIS.map(p => el('option', { value: p, text: `${priName(p)} — ${CADENCE[p].label}`, selected: p === defPri })))
  const date = el('input', { type: 'date', value: ymd(addBusinessDays(T, 2)) })
  const time = el('input', { type: 'time', value: '' })
  const step = el('input', { placeholder: 'Next step — e.g. send comps, call back Wednesday' })
  const myB = personBuildings(r)
  const about = el('select', null, myB.map((bid, i) => el('option', { value: bid, text: bid === BCTX.id && BCTX.b ? bTitle(BCTX.b) : `Building #${i + 1}`, selected: i === 0 })))
  if (myB.length > 1) sb.from('prospect_buildings').select('id,address,property_name,city').in('id', myB).then(({ data }) => { for (const o of about.options) { const x = (data || []).find(d => String(d.id) === o.value); if (x) o.textContent = [bTitle(x), x.city].filter(Boolean).join(', ') } })
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary', type: 'submit' })
  const ownerOnly = el('div', { class: 'stack' }, el('label', { class: 'f' }, 'Tag', pri), myB.length > 1 ? el('label', { class: 'f' }, 'Talked about', about) : null)
  const hint = el('p', { class: 'muted', style: 'font-size:12.5px;margin:0' })
  const whoBtns = [['owner', 'The owner / decision maker'], ['other', 'Someone else (office, tenant, assistant)']].map(([k, label]) =>
    el('button', { type: 'button', class: 'chip', onclick: () => { who = k; sync() } }, label))
  const sync = () => {
    whoBtns[0].classList.toggle('on', who === 'owner'); whoBtns[1].classList.toggle('on', who === 'other')
    ownerOnly.classList.toggle('hidden', who !== 'owner')
    save.textContent = who === 'owner' ? 'Save — add to contacts' : 'Save — keep as prospect'
    hint.textContent = who === 'owner' ? 'They become a contact with this tag and follow-up (on your calendar). All of their buildings go on the card.' : 'Logs the call, marks this number good, and they come back up on your follow-up date. You stay on this building.'
  }
  sync()
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault(); err.textContent = ''
    const note = notes.value.trim()
    if (!note) { err.textContent = 'Add a quick note about the call.'; return }
    if (who === 'owner' && !date.value) { err.textContent = 'Pick a follow-up date.'; return }
    save.disabled = true
    try {
      if (who === 'owner') {
        await convertProspect(r, ph, { priority: pri.value, convNote: note, aboutId: about.value, myB, next: date.value, nextTime: time.value || null, nextNote: step.value.trim() || 'Follow up' })
        return
      }
      const now = nowIso()
      const patch = { status: 'Attempted', attempts: (r.attempts || 0) + 1, last_attempt_at: now, updated_at: now,
        next_attempt_on: date.value || ymd(addBusinessDays(T, 1)), callback_time: date.value ? time.value || null : null, callback_note: date.value ? step.value.trim() || 'Follow up' : null }
      const res = await Promise.all([
        ph ? sb.from('prospect_phones').update({ status: 'Good', attempts: (ph.attempts || 0) + 1, last_called_at: now }).eq('id', ph.id) : Promise.resolve({}),
        sb.from('prospect_calls').insert({ prospect_id: r.id, phone_id: ph?.id || null, outcome: `Spoke — not the owner${ph ? ' (' + ph.phone + ')' : ''}`, notes: note }),
        sb.from('prospects').update(patch).eq('id', r.id)])
      const bad = res.find(x => x.error); if (bad) throw bad.error
      if (BCTX.note) BCTX.note.value = ''
      await openProspect(r.id); refreshProspects()
      toast(`Logged · back up ${fmt(patch.next_attempt_on, { weekday: 'short', month: 'short', day: 'numeric' })}`)
    } catch (x) { err.textContent = x.message || String(x); save.disabled = false }
  } },
    el('h2', { text: `Spoke on ${ph ? ph.phone : 'another number'}` }),
    el('p', { class: 'muted', text: r.owner_name + (BCTX.b ? ' · ' + bTitle(BCTX.b) : '') }),
    el('div', { class: 'f' }, 'Who did you talk to?', el('div', { class: 'actions', style: 'margin-top:4px' }, whoBtns)),
    el('label', { class: 'f' }, 'Notes', notes),
    ownerOnly,
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Follow up on', date), el('label', { class: 'f' }, 'Time (optional)', time)),
    el('label', { class: 'f' }, 'Next step', step),
    hint, err,
    el('div', { class: 'actions' }, save, el('button', { class: 'btn', type: 'button', onclick: () => openProspect(r.id) }, 'Cancel')))
  DRAWER.kind = null
  showDrawer(form)
  notes.focus()
}

/* Add / edit one prospect */
function openProspectForm(r = {}) {
  const editing = !!r.id
  const f = {}
  for (const k of ['owner_name', 'company', 'property_address', 'city', 'county', 'zip', 'product_type', 'mailing_address', 'email'])
    f[k] = el('input', { value: r[k] ?? '', required: k === 'owner_name' })
  const phones = el('input', { placeholder: 'Comma separated' })
  const notes = el('textarea', { rows: 3, text: r.notes || '' })
  const err = el('div', { class: 'err' })
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault()
    const row = Object.fromEntries(Object.entries(f).map(([k, i]) => [k, i.value.trim() || null]))
    row.notes = notes.value.trim() || null; row.updated_at = nowIso()
    if (!row.county && row.city) row.county = CITY_COUNTY[norm(row.city)] || null
    let id = r.id
    if (editing) { const { error } = await sb.from('prospects').update(row).eq('id', id); if (error) { err.textContent = error.message; return } }
    else { row.source = 'Added by hand'; row.next_attempt_on = ymd(today()); const { data, error } = await sb.from('prospects').insert(row).select('id').single(); if (error) { err.textContent = error.message; return } id = data.id }
    const list = phones.value.split(/[,;\n]/).map(x => x.trim()).filter(x => x.replace(/\D/g, '').length >= 7)
    if (list.length) await sb.from('prospect_phones').upsert(list.map(p => ({ prospect_id: id, phone: fmtPhone(p) })), { onConflict: 'prospect_id,digits', ignoreDuplicates: true })
    refreshProspects(); openProspect(id)
  } },
    el('h2', { text: editing ? 'Edit prospect' : r._building ? 'Add an owner / manager to ' + bTitle(r._building) : 'New prospect' }),
    el('label', { class: 'f' }, 'Owner name', f.owner_name), el('label', { class: 'f' }, 'Company / entity', f.company),
    el('label', { class: 'f' }, 'Property address', f.property_address),
    el('div', { class: 'row3' }, el('label', { class: 'f' }, 'City', f.city), el('label', { class: 'f' }, 'County', f.county), el('label', { class: 'f' }, 'ZIP', f.zip)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Property type', f.product_type), el('label', { class: 'f' }, 'Email', f.email)),
    el('label', { class: 'f' }, 'Mailing address', f.mailing_address),
    el('label', { class: 'f' }, editing ? 'Add phone numbers' : 'Phone numbers', phones),
    el('label', { class: 'f' }, 'Notes', notes),
    err, el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'submit' }, 'Save'), el('button', { class: 'btn', type: 'button', onclick: () => editing ? openProspect(r.id) : r._building ? openBuilding(r._building.id, { back: true }) : closeDrawer() }, 'Cancel')))
  DRAWER.kind = null
  showDrawer(form)
}

/* CSV import with column matching */
const IMPORT_FIELDS = [
  ['owner_name', 'Owner name', /^(owner|owner ?name|owner ?1|full ?name|name|contact ?name)$/i],
  ['first_name', 'First name', /first/i],
  ['last_name', 'Last name', /last ?name|^last$/i],
  ['company', 'Company / entity', /(company|entity|business|organization|llc)/i],
  ['property_address', 'Property address', /^(property ?address|site ?address|situs.*|address|street ?address|property ?street)$/i],
  ['city', 'Property city', /^(property ?city|site ?city|situs ?city|city)$/i],
  ['county', 'County', /county/i],
  ['zip', 'Property ZIP', /^(property ?zip|site ?zip|situs ?zip|zip|zip ?code|postal ?code)$/i],
  ['mailing_address', 'Mailing address', /mail.*(addr|street)|owner ?address/i],
  ['mailing_city', 'Mailing city', /mail.*city|owner ?city/i],
  ['mailing_state', 'Mailing state', /mail.*state|owner ?state/i],
  ['mailing_zip', 'Mailing ZIP', /mail.*zip|owner ?zip/i],
  ['email', 'Email', /e-?mail/i],
  ['product_type', 'Property type', /(property ?type|land ?use|use ?code|use$|^type$)/i],
  ['building_sf', 'Building SF', /(sq ?ft|sqft|square|building ?size|bldg ?sf|^sf$|living ?area)/i],
  ['year_built', 'Year built', /year ?built/i],
  ['parcel_id', 'Parcel ID', /(parcel|apn|folio)/i],
  ['notes', 'Notes', /note/i],
]
function openImport() { DRAWER.kind = null; showDrawer(importPanel({ inDrawer: true })) }
// The import form — used in the drawer and on the "Import list" tab. Every import becomes a named call list on Prospects.
function importPanel({ inDrawer } = {}) {
  const file = el('input', { type: 'file', accept: '.csv,text/csv' })
  const body = el('div', { class: 'stack' })
  const listName = el('input', { placeholder: 'e.g. Pinellas office owners · Dec 2026', list: 'import-lists', 'data-keep': 'ilist' })
  const known = el('datalist', { id: 'import-lists' }, (P.lists || []).map(l => el('option', { value: l.list_name })))
  const wrap = el('div', { class: 'stack' },
    inDrawer ? el('h2', { text: 'Import a list' }) : null,
    el('p', { class: 'muted', text: 'One owner per row. Any number of phone columns works (Phone 1, Phone 2, Mobile…). Excel: File → Save As → CSV. Owners whose number is already in your contacts are skipped, and duplicates are merged.' }),
    el('label', { class: 'f' }, 'List name (shows in the Prospects list picker — type an existing name to add to that list)', listName, known),
    el('label', { class: 'f' }, 'CSV file', file), body)
  file.onchange = () => {
    const fl = file.files[0]; if (!fl) return
    body.replaceChildren(el('div', { class: 'muted', text: 'Reading file…' }))
    Papa.parse(fl, { header: true, skipEmptyLines: true, complete: res => mapStep(res, fl.name), error: e => body.replaceChildren(el('div', { class: 'err', text: e.message })) })
  }
  function mapStep(res, fname) {
    const cols = (res.meta.fields || []).filter(Boolean)
    const used = new Set(), pick = {}
    for (const [k, , re] of IMPORT_FIELDS) { const c = cols.find(c => !used.has(c) && re.test(c.trim())); if (c) { pick[k] = c; used.add(c) } }
    const isPhoneCol = c => /(phone|mobile|cell|landline|wireless|tel\b|number)/i.test(c) && !/(type|status|dnc|score|litig|carrier|line ?type|count)/i.test(c)
    const selects = {}
    const grid = el('div', { class: 'map-grid' }, IMPORT_FIELDS.map(([k, label]) => {
      selects[k] = el('select', null, el('option', { value: '', text: '— skip —' }), cols.map(c => el('option', { value: c, text: c, selected: pick[k] === c })))
      return el('label', { class: 'f' }, label, selects[k])
    }))
    const phoneBoxes = cols.map(c => el('label', { class: 'chk small' }, el('input', { type: 'checkbox', checked: isPhoneCol(c), value: c }), c))
    const source = el('input', { value: fname.replace(/\.csv$/i, '') })
    const status = el('div', { class: 'muted' })
    const go = el('button', { class: 'btn primary' }, `Import ${res.data.length.toLocaleString()} rows`)
    go.onclick = async () => {
      go.disabled = true
      const map = Object.fromEntries(Object.entries(selects).map(([k, s]) => [k, s.value]).filter(([, v]) => v))
      if (!map.owner_name && !map.first_name && !map.company) { status.textContent = 'Pick the column with the owner name.'; go.disabled = false; return }
      const pcs = phoneBoxes.map(l => l.querySelector('input')).filter(i => i.checked).map(i => i.value)
      const ln = listName.value.trim() || fname.replace(/\.csv$/i, '')
      try { await runImport(res.data, map, pcs, source.value.trim() || fname, status, ln) } catch (x) { status.textContent = 'Import failed: ' + (x.message || x); go.disabled = false }
    }
    body.replaceChildren(
      el('div', { class: 'muted', text: `${res.data.length.toLocaleString()} rows · ${cols.length} columns. Check the matches below.` }),
      grid,
      el('div', { class: 'section-title', text: 'Phone number columns' }),
      el('div', { class: 'phone-cols' }, phoneBoxes),
      el('label', { class: 'f' }, 'Source (shown on each prospect)', source),
      status, el('div', { class: 'actions' }, go))
  }
  return wrap
}
async function runImport(rows, map, phoneCols, source, status, listName = null) {
  const get = (r, k) => map[k] ? String(r[map[k]] ?? '').trim() : ''
  const batch = source + ' · ' + ymd(today())
  const d10 = v => String(v || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '')
  const contactDigits = new Set(S.contacts.map(c => d10(c.phone)).filter(Boolean))
  status.textContent = 'Checking for duplicates…'
  const existing = new Set()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('prospects').select('owner_name,property_address').range(from, from + 999)
    if (error) throw error
    for (const x of data) existing.add(norm(x.owner_name) + '|' + norm(x.property_address))
    if (data.length < 1000) break
  }
  const merged = new Map(); let skippedContact = 0, skippedDup = 0, noName = 0
  for (const r of rows) {
    const owner = get(r, 'owner_name') || [get(r, 'first_name'), get(r, 'last_name')].filter(Boolean).join(' ') || get(r, 'company')
    if (!owner) { noName++; continue }
    const phones = [...new Set(phoneCols.map(c => String(r[c] ?? '').trim()).filter(p => d10(p).length === 10).map(fmtPhone))]
    if (phones.some(p => contactDigits.has(d10(p)))) { skippedContact++; continue }
    const city = get(r, 'city'), prop = get(r, 'property_address')
    const key = norm(owner) + '|' + norm(prop)
    if (existing.has(key)) { skippedDup++; continue }
    const cur = merged.get(key)
    if (cur) { cur.phones = [...new Set([...cur.phones, ...phones])]; if (cur.phones.length) cur.row.status = 'New'; continue }
    const sf = parseFloat(get(r, 'building_sf').replace(/[^\d.]/g, '')), yb = parseInt(get(r, 'year_built'), 10)
    let county = get(r, 'county').replace(/\s*county$/i, '').trim()
    if (county) county = county.replace(/\b\w/g, ch => ch.toUpperCase()).replace(/\B\w+/g, w => w.toLowerCase())
    if (!county && city) county = CITY_COUNTY[norm(city)] || null
    merged.set(key, { phones, row: {
      owner_name: owner, company: get(r, 'company') || null, property_address: prop || null, city: city || null, county: county || null, zip: get(r, 'zip') || null,
      mailing_address: get(r, 'mailing_address') || null, mailing_city: get(r, 'mailing_city') || null, mailing_state: get(r, 'mailing_state') || null, mailing_zip: get(r, 'mailing_zip') || null,
      email: get(r, 'email') || null, product_type: get(r, 'product_type') || null, building_sf: isNaN(sf) ? null : sf, year_built: isNaN(yb) ? null : yb,
      parcel_id: get(r, 'parcel_id') || null, notes: get(r, 'notes') || null, source, import_batch: batch,
      status: phones.length ? 'New' : 'Bad data', list_name: listName } })
  }
  const items = [...merged.values()]
  let done = 0, phonesAdded = 0
  for (let i = 0; i < items.length; i += 250) {
    const chunk = items.slice(i, i + 250)
    const { data, error } = await sb.from('prospects').insert(chunk.map(x => ({ ...x.row, next_attempt_on: x.row.next_attempt_on || ymd(today()) }))).select('id')
    if (error) throw error
    const ph = []
    data.forEach((d, j) => chunk[j].phones.forEach(p => ph.push({ prospect_id: d.id, phone: p })))
    for (let k = 0; k < ph.length; k += 1000) {
      const { error: e2 } = await sb.from('prospect_phones').upsert(ph.slice(k, k + 1000), { onConflict: 'prospect_id,digits', ignoreDuplicates: true })
      if (e2) throw e2
    }
    done += chunk.length; phonesAdded += ph.length
    status.textContent = `Imported ${done.toLocaleString()} of ${items.length.toLocaleString()}…`
  }
  closeDrawer(); IMPORT.node = null; IMPORT.loaded = false
  Object.assign(P, { county: '', status: 'tocall', page: 0 })
  if (listName) { P.list = listName; try { localStorage.setItem('pList', listName) } catch { } }
  await refreshProspects(); go('prospects')
  const extra = [skippedContact && `${skippedContact} already in contacts`, skippedDup && `${skippedDup} duplicates`, noName && `${noName} rows with no name`].filter(Boolean)
  toast(`Imported ${done.toLocaleString()} owners · ${phonesAdded.toLocaleString()} numbers` + (extra.length ? ` · skipped ${extra.join(', ')}` : ''))
}

/* Owners with no live number → CSV for BatchSkipTracing */
async function exportSkipTrace() {
  const rows = []
  for (let from = 0; ; from += 1000) {
    let q = sb.from('prospects').select('owner_name,company,property_address,city,zip,county,mailing_address,mailing_city,mailing_state,mailing_zip,skip_trace_list,list_name').eq('status', 'Bad data')
    if (P.list) q = q.or(`skip_trace_list.eq."${P.list}",list_name.eq."${P.list}"`) // a chosen call list exports only its own owners
    if (P.county) q = P.county === 'Unknown' ? q.is('county', null) : q.eq('county', P.county)
    const { data, error } = await q.range(from, from + 999)
    if (error) { toast(error.message); return }
    rows.push(...data); if (data.length < 1000) break
  }
  if (!rows.length) { toast('No owners need skip tracing right now'); return }
  const split = n => { const parts = String(n || '').trim().split(/\s+/); return parts.length > 1 ? [parts.slice(0, -1).join(' '), parts.at(-1)] : [n || '', ''] }
  const q = v => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v }
  const head = ['First Name', 'Last Name', 'Company', 'Property Address', 'Property City', 'Property State', 'Property Zip', 'Mailing Address', 'Mailing City', 'Mailing State', 'Mailing Zip', 'County', 'List']
  const lines = rows.map(r => { const [fn, ln] = r.company ? ['', ''] : split(r.owner_name); return [fn, ln, r.company || '', r.property_address, r.city, 'FL', r.zip, r.mailing_address, r.mailing_city, r.mailing_state, r.mailing_zip, r.county, r.skip_trace_list || r.list_name || ''].map(q).join(',') })
  const a = el('a', { href: URL.createObjectURL(new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' })), download: `skip-trace-${slug(P.list || P.county || 'all')}-${ymd(today())}.csv` })
  document.body.append(a); a.click(); a.remove()
  toast(`${rows.length} owners exported for skip tracing`)
}

/* ---------- KPIs (weekly scorecard) ---------- */
// Every activity is counted from what's already logged: cold-list dials (prospect_calls) and contact conversations.
const KPI_KINDS = {
  meeting_held: 'Meeting held', bov: 'Strategic analysis delivered', listing: 'Exclusive listing signed',
  contract: 'Contract signed', closed: 'Deal closed',
}
// Cole's annual goals: [floor (survival), target (aim), game (excel)]
const YEAR_GOALS = [
  ['income', 'Net income', [60000, 80000, 100000], 'money'],
  ['closed', 'Closings', [3, 4, 5]],
  ['contract', 'Contracts signed', [4, 5, 7]],
  ['listing', 'Exclusives obtained', [5, 6, 8]],
  ['bov', 'Proposals presented (strategic analyses)', [50, 60, 80]],
  ['mheld', 'Meetings attended', [100, 120, 160]],
]
const WORK_WEEKS = 50
// Weekly tiers: calls straight from Cole's plan; meetings/proposals = annual goal ÷ 50 working weeks
const WEEK_GOALS = { dials: [200, 250, 300], mheld: [2, 2.4, 3.2], mset: [2, 2.4, 3.2], bov: [1, 1.2, 1.6] }
const TIER = ['Floor', 'Target', 'Game']
const goalYearStart = () => { try { return localStorage.getItem('goalYearStart') || '2026-09-23' } catch { return '2026-09-23' } }
const MEET_SET_RE = /\b(meeting (is )?(set|booked|scheduled|confirmed)|(set|booked|scheduled) (a |an |the )?(meeting|appointment|walk-?through)|meeting on (mon|tue|wed|thu|fri|sat|sun)|meet(ing)? (with )?(him|her|them) (on|at|next))/
const MEET_NEG_RE = /\b(no meeting|not (set|booked)|didn'?t (set|book)|won'?t meet|doesn'?t want to meet|declined (a |the )?meeting|without (a |setting a )?meeting|to (set|book|schedule)|needs? to (set|book)|next step|circle back|try(ing)? to|hop(e|ing) to|plan(ning)? to|wants? to|goal|should)\b/ // a note about a meeting he still wants to set isn't a meeting set
// A call note that set a meeting is still a conversation (counts as a dial + conversation too)
const isTalkMeeting = n => { const l = String(n || '').trim().toLowerCase(); return !/^(meeting set|booked in-person meeting)/.test(l) && MEET_SET_RE.test(l) && !MEET_NEG_RE.test(l) }
// A cancelled meeting still counts as a meeting set (or held) in the KPIs — returns that kind, or null if not a cancellation.
// No-shows and duplicates are not counted.
function cancelledKind(n) {
  const l = String(n || '').trim().toLowerCase()
  if (/^meeting cancel/.test(l)) { const k = convKind(String(n).replace(/^[\s\S]*?\bwas:\s*/i, '')); return k === 'mheld' ? 'mheld' : 'mset' }
  if (/^(meeting set|booked in-person meeting)/.test(l) && /\bcancel(l?ed)?\b/.test(l) && !/no[- ]show/.test(l)) return 'mset'
  return null
}
function convKind(n) {
  const t = String(n || '').trim(), l = t.toLowerCase()
  if (/^(no answer|didnt answer|didn't answer)/.test(l) || /^called \(.*no answer/.test(l)) return 'na'
  if (/^left voicemail/.test(l) || /left vm/.test(l)) return 'vm'
  if (/^meeting (rescheduled|confirmed|moved|changed)/.test(l)) return 'note' // same meeting, new time — not another meeting
  if (/^meeting (cancel|no-show|removed)/.test(l)) return 'note' // removed from Meetings (no-show / cancelled) — kept as history, not counted
  if (/^(meeting set|booked in-person meeting)/.test(l) && /\b(did ?n[o']t happen|didn'?t happen|cancel(l?ed)?|no[- ]show)\b/.test(l)) return 'note'
  if (/^(meeting set|booked in-person meeting)/.test(l)) return 'mset'
  if (/^(meeting held|in-person meeting|zoom bov meeting)/.test(l)) return 'mheld'
  if (MEET_SET_RE.test(l) && !MEET_NEG_RE.test(l)) return 'mset'   // a call note that mentions booking a meeting
  if (/\b(met with|meeting held|had (our|the|a) meeting)\b/.test(l) && !/\b(set|book|schedul)/.test(l) && /^(met|had)/.test(l)) return 'mheld'
  if (/^(strategic analysis delivered|sent follow-up email with bov|bov delivered)/.test(l)) return 'bov'
  if (/^(listing signed|exclusive listing signed|exclusive signed)/.test(l)) return 'listing'
  if (/^contract signed/.test(l)) return 'contract'
  if (/^deal closed/.test(l)) return 'closed'
  if (/^text sent/.test(l)) return 'texts'
  if (/^text received/.test(l)) return 'textin'
  if (/^(sent |replied|he emailed|she emailed|emailed)/.test(l)) return 'email'
  if (/^(ownership note|added to crm|going over the building|follow up on bov|workign with|working with|cole confirmed|played pickleball|arrived late|note:)/.test(l)) return 'note'
  if (l === 'called') return 'dial'
  return 'talk'
}
// The date a "Meeting set for Wed, Nov 11 …" note is for (null if no date in the note)
const _MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 }
function meetingDateOf(note, setOn) {
  const m = String(note || '').match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b/i)
    || String(note || '').match(/\b()(\d{1,2})\/(\d{1,2})\b/)
  if (!m) return null
  const base = new Date((setOn || ymd(today())) + 'T12:00:00')
  const mon = m[1] ? _MON[m[1].slice(0, 3).toLowerCase()] : Number(m[2]) - 1, day = m[1] ? Number(m[2]) : Number(m[3])
  const d = new Date(base.getFullYear(), mon, day, 12)
  if (d < base - 60 * 864e5) d.setFullYear(d.getFullYear() + 1) // a December set for "Jan 5" is next year
  return ymd(d)
}
// One meeting per contact until it's held: a later "meeting set" for the same contact while one is still
// on the books (not held, and its date hasn't passed) is a reschedule, not a new meeting.
function walkMeetings(convs) {
  let pending = null
  const repeats = []
  for (const v of [...convs].sort((a, b) => String(a.talked_on).localeCompare(String(b.talked_on)) || a.id - b.id)) {
    const k = convKind(v.notes)
    if (pending && (pending.date ? pending.date < v.talked_on : v.talked_on > pending.until)) pending = null // that meeting date came and went
    if (k === 'mheld') pending = null
    else if (k === 'mset') {
      const date = meetingDateOf(v.notes, v.talked_on)
      if (pending) { repeats.push(v.id); if (date) pending.date = date }
      else pending = { id: v.id, date, until: ymd(addBusinessDays(new Date(v.talked_on + 'T12:00:00'), 15)) }
    }
  }
  return { pending, repeats }
}
let _MREP = null
function meetingRepeats() { // conversation ids that are just a reschedule of a meeting already counted
  const key = `${S.convos.length}|${S.convos[S.convos.length - 1]?.id || 0}`
  if (_MREP && _MREP.key === key) return _MREP.ids
  const by = new Map()
  for (const v of S.convos) (by.get(v.contact_id) || by.set(v.contact_id, []).get(v.contact_id)).push(v)
  const ids = new Set()
  for (const list of by.values()) for (const id of walkMeetings(list).repeats) ids.add(id)
  _MREP = { key, ids }; return ids
}
const pendingMeeting = contactId => walkMeetings(S.convos.filter(v => v.contact_id === contactId)).pending
const KPI = { week: null, calls: null, loading: false, from: null, time: null }
// Time on the phone: one row per call (dial → hang-up) and one per call block session
function logCallTime(kind, startMs, endMs, extra = {}) {
  const sec = Math.round((endMs - startMs) / 1000)
  if (!startMs || sec < 3 || (kind === 'call' && sec > 90 * 60)) return
  const row = { kind, started_at: new Date(startMs).toISOString(), seconds: sec, ...extra }
  sb.from('call_time').insert(row).then(({ error }) => { if (!error && KPI.time) { KPI.time.push(row); KIDX = null } })
}
const fmtHM = sec => { sec = Math.round(sec || 0); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m` }
const KPI_METRICS = [
  ['dials', 'Calls (working #s)'], ['total', 'Total dials (incl. bad #s)'], ['people', 'Owners dialed'], ['connects', 'Conversations'], ['rate', 'Contact rate'],
  ['vm', 'Voicemails left'], ['bad', 'Bad numbers'], ['mset', 'Meetings set'], ['mheld', 'Meetings attended'], ['m2', '2nd meetings'],
  ['bov', 'Proposals (strategic analyses)'], ['listing', 'Exclusives'], ['newc', 'New contacts'], ['texts', 'People texted'], ['textin', 'Text replies'], ['talktime', 'Time on calls'], ['blocktime', 'Call block time'], ['mcancel', 'Meetings cancelled'],
]
function _unusedKpiTargets() { let t = {}; try { t = JSON.parse(localStorage.getItem('kpiTargets') || '{}') } catch { } ; return Object.fromEntries(KPI_METRICS.map(([k, , d]) => [k, t[k] ?? d])) }
const monday = d => { const x = new Date(d); const w = (x.getDay() + 6) % 7; x.setDate(x.getDate() - w); x.setHours(0, 0, 0, 0); return x }
async function loadKpiCalls(from) {
  if (KPI.loading) return
  if (KPI.calls && KPI.from && KPI.from <= from) {
    // already loaded — top up with any dials made since (at most every 20s)
    if (Date.now() - (KPI.at || 0) < 20000) return
    KPI.loading = true; KPI.at = Date.now()
    const { data } = await sb.from('prospect_calls').select('id, prospect_id, outcome, called_at').gt('id', KPI.maxId || 0).order('id').limit(1000)
    KPI.loading = false
    if (data?.length) { KPI.calls.push(...data); KPI.maxId = data[data.length - 1].id; if (S.tab === 'kpis') render({ soft: true }) }
    return
  }
  KPI.loading = true
  const rows = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from('prospect_calls').select('id, prospect_id, outcome, called_at').gte('called_at', new Date(from.getTime() - 864e5).toISOString()).order('id').range(i, i + 999)
    if (error) { toast(error.message); break }
    rows.push(...data); if (data.length < 1000) break
  }
  const { data: tm } = await sb.from('call_time').select('kind, started_at, seconds').gte('started_at', new Date(from.getTime() - 864e5).toISOString()).limit(5000)
  KPI.time = tm || []
  KPI.calls = rows; KPI.from = from; KPI.loading = false; KPI.at = Date.now(); KPI.maxId = rows.length ? rows[rows.length - 1].id : 0
  if (S.tab === 'kpis') render({ soft: true })
}
const _nyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
const nyDay = ts => _nyFmt.format(new Date(ts))
// Calls and conversations grouped by day once (instead of re-scanning everything for every day on screen)
let KIDX = null
function kpiIndex() {
  const last = S.convos[S.convos.length - 1]
  const key = `${(KPI.calls || []).length}|${KPI.maxId || 0}|${S.convos.length}|${last?.id || 0}|${S.contacts.length}|${(KPI.time || []).length}`
  if (KIDX && KIDX.key === key) return KIDX
  const calls = new Map(), convos = new Map(), newc = new Map(), time = new Map()
  for (const t of KPI.time || []) { const d = nyDay(t.started_at), x = time.get(d) || time.set(d, { call: 0, block: 0 }).get(d); x[t.kind] += t.seconds }
  for (const c of KPI.calls || []) { const d = c._d || (c._d = nyDay(c.called_at)); (calls.get(d) || calls.set(d, []).get(d)).push(c) }
  for (const v of S.convos) (convos.get(v.talked_on) || convos.set(v.talked_on, []).get(v.talked_on)).push(v)
  for (const c of S.contacts) if (c.created_at) { const d = nyDay(c.created_at); newc.set(d, (newc.get(d) || 0) + 1) }
  KIDX = { key, calls, convos, newc, time, memo: new Map() }
  return KIDX
}
function kpiDay(day) {
  const idx = kpiIndex()
  if (idx.memo.has(day)) return { ...idx.memo.get(day) }
  const m = { mcancel: 0, texts: 0, textin: 0, total: 0, dials: 0, people: 0, connects: 0, vm: 0, na: 0, bad: 0, mset: 0, mheld: 0, m2: 0, bov: 0, listing: 0, contract: 0, closed: 0, income: 0, newc: 0, email: 0 }
  const ppl = new Set()
  for (const c of idx.calls.get(day) || []) {
    const o = c.outcome || ''
    if (/^(undo|talked)/i.test(o)) continue // conversions are counted from the contact's conversation
    m.total++ // every dial, bad numbers included — total effort
    if (/^(wrong number|disconnected)/i.test(o)) { m.bad++; continue } // bad numbers don't count toward the dial goal
    m.dials++; ppl.add('p' + c.prospect_id)
    if (/^(reached|do not call|spoke)/i.test(o)) m.connects++
    else if (/^left voicemail/i.test(o)) m.vm++
    else if (/^no answer/i.test(o)) m.na++
  }
  const seen = new Set()
  for (const v of idx.convos.get(day) || []) {
    const ck = cancelledKind(v.notes)
    if (ck) { m.mcancel++; if (!seen.has(v.contact_id + '|' + ck)) { seen.add(v.contact_id + '|' + ck); m[ck]++ } continue }
    const k = convKind(v.notes), key = v.contact_id + '|' + k
    if (k === 'mset' && meetingRepeats().has(v.id)) continue // rescheduled time for a meeting already counted
    if (k === 'mset' && isTalkMeeting(v.notes) && !seen.has(v.contact_id + '|talk')) { seen.add(v.contact_id + '|talk'); m.dials++; m.total++; m.connects++; ppl.add('c' + v.contact_id) }
    if (seen.has(key)) continue; seen.add(key)
    if (['talk', 'na', 'vm', 'dial'].includes(k)) { m.dials++; m.total++; ppl.add('c' + v.contact_id) } // contact calls count in both dials and total
    if (k === 'talk') m.connects++
    else if (k === 'vm') m.vm++
    else if (k === 'na') m.na++
    else if (k in m) m[k]++
    if (k === 'closed') { const f = String(v.notes).match(/\$\s?([\d,]+(?:\.\d+)?)\s*(k)?/i); if (f) m.income += Number(f[1].replace(/,/g, '')) * (f[2] ? 1000 : 1) }
  }
  m.m2 = repeatMeetings().filter(r => r.v.talked_on === day).length // set or held with someone already met
  m.newc = idx.newc.get(day) || 0
  const tt = idx.time.get(day); m.talktime = tt?.call || 0; m.blocktime = tt?.block || 0
  m.people = ppl.size
  idx.memo.set(day, m)
  return { ...m }
}
function kpiSum(days) {
  const t = days.map(kpiDay).reduce((a, m) => { for (const k in m) a[k] = (a[k] || 0) + m[k]; return a }, {})
  t.rate = t.dials ? t.connects / t.dials : 0
  return t
}
const dayList = (start, n) => Array.from({ length: n }, (_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return ymd(d) })
const pct = x => (x * 100).toFixed(x && x < .1 ? 1 : 0) + '%'
function kpiView() {
  const thisMon = monday(today())
  if (!KPI.week) KPI.week = thisMon
  const wk = KPI.week, earliest = new Date(Math.min(wk, thisMon)); earliest.setDate(earliest.getDate() - 7 * 7)
  loadKpiCalls(earliest)
  if (!KPI.calls) return el('div', { class: 'card empty', text: 'Loading your numbers…' })
  const days = dayList(wk, 7), weekDays = days.slice(0, 5)
  const tot = kpiSum(days)
  const prev = (() => { const d = new Date(wk); d.setDate(d.getDate() - 7); return kpiSum(dayList(d, 7)) })()
  const isThis = +wk === +thisMon
  const elapsed = isThis ? Math.min(5, Math.max(1, ((today().getDay() + 6) % 7) + 1)) : 5
  const fmtv = (k, v) => k === 'rate' ? pct(v || 0) : (k === 'talktime' || k === 'blocktime') ? fmtHM(v) : (v || 0).toLocaleString()
  // gold = game goal, green = target, yellow = floor, red = below floor (pro-rated by weekday for the current week)
  const status = (k, v) => {
    const g = WEEK_GOALS[k]; if (!g) return ''
    const f = isThis ? elapsed / 5 : 1
    return v >= g[2] * f ? 'game' : v >= g[1] * f ? 'hit' : v >= g[0] * f ? 'pace' : 'miss'
  }
  const cards = KPI_METRICS.filter(([k]) => !['na', 'listing'].includes(k)).map(([k, label]) => {
    const v = tot[k] || 0, st = status(k, v), d = (v - (prev[k] || 0))
    const drill = MEET_KINDS[k] ? () => openMeetingList(k, days, `${label} · week of ${fmt(ymd(wk), { month: 'short', day: 'numeric' })}`) : null
    return el('div', { class: 'kpi ' + st + (drill ? ' click' : ''), onclick: drill, title: drill ? 'Click to see who you met with' : null },
      el('div', { class: 'kpi-l', text: label + (drill ? '  ›' : '') }),
      el('div', { class: 'kpi-v', text: fmtv(k, v) }),
      el('div', { class: 'kpi-s' },
        WEEK_GOALS[k] ? el('span', { text: WEEK_GOALS[k].map((g, i) => `${TIER[i]} ${+g.toFixed(1)}`).join(' · ') }) : null,
        el('span', { class: 'muted', text: `${k === 'rate' ? (d >= 0 ? '+' : '') + (d * 100).toFixed(1) + ' pts' : (k === 'talktime' || k === 'blocktime') ? (d >= 0 ? '+' : '−') + fmtHM(Math.abs(d)) : (d >= 0 ? '+' : '') + d} vs last wk` })))
  })
  const rowsDef = [['dials', 'Dials (working #s)'], ['total', 'Total dials (incl. bad #s)'], ['people', 'Owners dialed'], ['connects', 'Conversations'], ['rate', 'Contact rate'], ['vm', 'Voicemails'], ['na', 'No answer'], ['bad', 'Bad numbers'], ['mset', 'Meetings set'], ['mheld', 'Meetings held'], ['m2', '2nd meetings'], ['bov', 'Analyses delivered'], ['listing', 'Listings'], ['newc', 'New contacts'], ['texts', 'People texted'], ['textin', 'Text replies'], ['talktime', 'Time on calls'], ['blocktime', 'Call block time'], ['mcancel', 'Meetings cancelled']]
  const perDay = weekDays.map(d => { const m = kpiDay(d); m.rate = m.dials ? m.connects / m.dials : 0; return m })
  const daily = el('table', { class: 'kpi-table' },
    el('thead', null, el('tr', null, el('th', { text: '' }), weekDays.map(d => el('th', { text: fmt(d, { weekday: 'short', month: 'numeric', day: 'numeric' }) })), el('th', { text: 'Week' }))),
    el('tbody', null, rowsDef.map(([k, label]) => el('tr', null, el('td', { text: label }), perDay.map(m => el('td', { text: m.dials || k !== 'rate' ? fmtv(k, m[k]) : '—' })), el('td', { class: 'tot', text: fmtv(k, tot[k]) })))))
  const weeks = Array.from({ length: 8 }, (_, i) => { const d = new Date(thisMon); d.setDate(d.getDate() - 7 * (7 - i)); return d })
  const wkTot = weeks.map(d => kpiSum(dayList(d, 7)))
  const trend = el('table', { class: 'kpi-table' },
    el('thead', null, el('tr', null, el('th', { text: 'Week of' }), weeks.map(d => el('th', { class: +d === +wk ? 'cur' : '', text: fmt(ymd(d), { month: 'short', day: 'numeric' }) })))),
    el('tbody', null, rowsDef.filter(([k]) => k !== 'na').map(([k, label]) => el('tr', null, el('td', { text: label }), wkTot.map((m, i) => el('td', { class: (+weeks[i] === +wk ? 'cur ' : '') + status(k, m[k]), text: fmtv(k, m[k]) }))))))
  const shift = n => { const d = new Date(KPI.week); d.setDate(d.getDate() + 7 * n); KPI.week = d; render({ soft: true }) }
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'KPIs' }), el('p', { class: 'muted', text: `Week of ${fmt(ymd(wk), LONG)}${isThis ? ' · this week' : ''}` })),
      el('div', { class: 'actions' },
        el('button', { class: 'btn small', onclick: () => shift(-1) }, '‹ Prev week'),
        !isThis ? el('button', { class: 'btn small', onclick: () => { KPI.week = thisMon; render({ soft: true }) } }, 'This week') : null,
        el('button', { class: 'btn small', disabled: isThis, onclick: () => shift(1) }, 'Next week ›'),
        el('button', { class: 'btn small ghost', onclick: openGoalYear }, 'Goal year'))),
    el('p', { class: 'muted', style: 'margin:-6px 0 12px;font-size:13px', text: `Gold = game · green = target · yellow = floor · red = below floor${isThis ? ` (paced for day ${elapsed} of 5)` : ''}` }),
    el('div', { class: 'kpi-grid' }, cards),
    yearSection(),
    cancelSection(),
    bestTimesSection(),
    el('div', { class: 'section-title', text: 'Day by day' }),
    el('div', { class: 'card', style: 'overflow-x:auto' }, daily),
    el('div', { class: 'section-title', text: 'Last 8 weeks' }),
    el('div', { class: 'card', style: 'overflow-x:auto' }, trend),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin-top:10px', text: 'Counted automatically: every outcome you tap on the Prospects tab and every call you log on a contact. Log meetings held, strategic analyses, exclusives, contracts and closings with the milestone buttons on each contact.' }))
}
/* ---------- KPIs: best times to call ---------- */
// Every Prospects dial has an exact timestamp; calls logged on a contact card the same day carry one too (called_at).
// "Pickup" = someone answered (spoke, reached, talked, meeting set, asked not to be called). Bad numbers are left out.
const BT = { rows: null, loading: false, range: localStorage.getItem('btRange') || '90', day: 'all', at: 0 }
const BT_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
const BT_SLOTS = Array.from({ length: 22 }, (_, i) => 8 * 60 + i * 30) // half hours, 8:00 AM – 6:30 PM Eastern (minutes after midnight)
const BT_MIN = 8 // fewer dials than this in a slot = not enough to judge (hatched)
const BT_TRUST = 20 // dials needed before a window can be called best / worst
const BT_PEAK = 15 // dials needed before a single half hour can be the peak
const _nyParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
function nySlot(ts) {
  const p = Object.fromEntries(_nyParts.formatToParts(new Date(ts)).map(x => [x.type, x.value]))
  return { dow: BT_DAYS.indexOf(p.weekday), slot: BT_SLOTS.indexOf(+p.hour * 60 + (+p.minute >= 30 ? 30 : 0)) }
}
async function loadBestTimes() {
  if (BT.loading || (BT.rows && Date.now() - BT.at < 60000)) return
  BT.loading = true
  const rows = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await sb.from('prospect_calls').select('outcome, called_at').order('id').range(i, i + 999)
    if (error) { toast(error.message); break }
    rows.push(...data); if (data.length < 1000) break
  }
  BT.rows = rows; BT.loading = false; BT.at = Date.now()
  if (S.tab === 'kpis') render({ soft: true })
}
function dialKind(outcome) {
  const o = String(outcome || '')
  if (/^undo/i.test(o) || /^(wrong number|disconnected)/i.test(o)) return null
  return /^(reached|do not call|spoke|talked)/i.test(o) ? 'pick' : 'dial'
}
function convDialKind(v) {
  if (v.outcome) return ['Spoke', 'Meeting set', 'Not interested'].includes(v.outcome) ? 'pick' : ['Left voicemail', 'No answer'].includes(v.outcome) ? 'dial' : null
  const k = convKind(v.notes)
  return k === 'talk' || k === 'mset' ? 'pick' : k === 'na' || k === 'vm' ? 'dial' : null
}
function bestTimesGrid() {
  const since = BT.range === 'all' ? 0 : Date.now() - Number(BT.range) * 864e5
  const grid = BT_DAYS.map(() => BT_SLOTS.map(() => ({ d: 0, p: 0 })))
  let total = 0, picks = 0
  const add = (ts, kind) => {
    if (!kind || !ts || +new Date(ts) < since) return
    const { dow, slot } = nySlot(ts)
    if (dow < 0 || slot < 0) return
    grid[dow][slot].d++; total++
    if (kind === 'pick') { grid[dow][slot].p++; picks++ }
  }
  for (const r of BT.rows || []) add(r.called_at, dialKind(r.outcome))
  for (const v of S.convos) if (v.called_at) add(v.called_at, convDialKind(v))
  return { grid, total, picks }
}
const slotLbl = (m, { long } = {}) => { const h = Math.floor(m / 60), mm = m % 60, h12 = ((h + 11) % 12) + 1, ap = h < 12 ? 'am' : 'pm'; return long || !mm ? `${h12}${mm ? ':' + pad(mm) : ''}${ap}` : ':30' }
const spanLbl = (i, n) => {
  const a = slotLbl(BT_SLOTS[i], { long: true }), b = slotLbl(BT_SLOTS[i] + 30 * n, { long: true })
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -2)}–${b}` : `${a}–${b}` // 12:30–2:30pm, 10am–12pm
}
function ringGauge(r) {
  const R = 52, C = 2 * Math.PI * R, f = Math.max(0, Math.min(1, r / .3)) // full ring = 30%
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 128 128'); svg.setAttribute('class', 'lx-ring'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `Pickup rate ${pct(r)}`)
  const circ = (stroke, dash) => { const c = document.createElementNS(ns, 'circle'); c.setAttribute('cx', 64); c.setAttribute('cy', 64); c.setAttribute('r', R); c.setAttribute('fill', 'none'); c.setAttribute('stroke', stroke); c.setAttribute('stroke-width', 6); if (dash) { c.setAttribute('stroke-dasharray', `${dash} ${C}`); c.setAttribute('stroke-linecap', 'round'); c.setAttribute('transform', 'rotate(-90 64 64)') } return c }
  svg.append(circ('#2c2b28'), circ('#c9ad7a', C * f))
  return el('div', { class: 'lx-ringwrap' }, svg, el('div', { class: 'lx-ringtxt' }, el('b', { text: pct(r) }), el('span', { text: 'Pickup rate' })))
}
// Meetings cancelled per year (they still count as meetings set above)
function cancelSection() {
  const by = new Map()
  for (const v of S.convos) { if (!cancelledKind(v.notes)) continue; const y = String(v.talked_on || '').slice(0, 4); if (!y) continue; (by.get(y) || by.set(y, []).get(y)).push(v) }
  const years = [...by.keys()].sort().reverse()
  const thisYr = String(today().getFullYear())
  if (!years.includes(thisYr)) years.unshift(thisYr)
  return el('div', null,
    el('div', { class: 'section-title', text: 'Meetings cancelled' }),
    el('div', { class: 'card cancel-yr' },
      el('div', { class: 'cy-row' }, years.map(y => { const list = by.get(y) || []
        const set = S.convos.filter(v => String(v.talked_on || '').startsWith(y) && (convKind(v.notes) === 'mset' || cancelledKind(v.notes) === 'mset')).length
        return el('div', { class: 'cy' + (list.length ? ' click' : ''), onclick: list.length ? () => openCancelList(y, list) : null },
          el('div', { class: 'cy-y', text: y }), el('b', { text: list.length }),
          el('span', { class: 'muted', text: set ? `of ${set} meetings set · ${Math.round(list.length / set * 100)}%` : 'meetings cancelled' })) })),
      el('p', { class: 'muted', style: 'font-size:12px;margin:10px 2px 0', text: 'Cancelled meetings still count toward meetings set. No-shows aren’t counted here.' })))
}
function openCancelList(y, list) {
  DRAWER.kind = null
  showDrawer(el('div', { class: 'stack' }, el('h2', { text: `Meetings cancelled · ${y}` }),
    el('ul', { class: 'list' }, [...list].sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on))).map(v => { const c = contactById(v.contact_id)
      return el('li', { class: 'item', onclick: () => c && openContact(c.id) }, el('div', { class: 'who' }, el('div', { class: 'name', text: c?.name || 'Contact' }),
        el('div', { class: 'sub', text: `${fmt(v.talked_on, { month: 'short', day: 'numeric' })} · ${String(v.notes).replace(/^[\s\S]*?\bwas:\s*/i, '').slice(0, 140)}` }))) }))))
}
function bestTimesSection() {
  loadBestTimes()
  const head = el('div', { class: 'lx-head' }, el('div', null, el('div', { class: 'lx-eyebrow', text: 'Calls · Eastern time' }), el('h2', { text: 'Call windows' })))
  if (!BT.rows) return el('section', { class: 'lux' }, head, el('p', { class: 'lx-note', text: 'Loading your call times…' }))
  const { grid, total, picks } = bestTimesGrid()
  const rate = c => c.d ? c.p / c.d : 0
  const overall = total ? picks / total : 0
  const sum = cells => cells.reduce((a, c) => ({ d: a.d + c.d, p: a.p + c.p }), { d: 0, p: 0 })
  const allSlots = BT_SLOTS.map((_, s) => sum(grid.map(row => row[s])))
  const dayTot = grid.map(sum)
  const day = BT.day ?? 'all'
  const slots = day === 'all' ? allSlots : grid[day]

  // Windows: best / worst run of n half hours with enough dials
  const window = (cells, n, pick, minD = n * 10) => {
    let out = null
    for (let i = 0; i + n <= cells.length; i++) {
      const c = sum(cells.slice(i, i + n))
      if (c.d >= minD && (!out || pick(rate(c), rate(out.c)))) out = { i, c }
    }
    return out
  }
  const bestWin = window(slots, 4, (a, b) => a > b)
  const deadZone = window(slots, 2, (a, b) => a < b)
  const peak = slots.map((c, i) => ({ i, c })).filter(x => x.c.d >= BT_PEAK).sort((a, b) => rate(b.c) - rate(a.c))[0]
  const bestDay = dayTot.map((c, i) => ({ i, c })).filter(x => x.c.d >= BT_TRUST).sort((a, b) => rate(b.c) - rate(a.c))[0]
  const blocks = BT_DAYS.map((name, i) => ({ name, best: window(grid[i], 4, (a, b) => a > b, BT_TRUST) }))
  const scopeRate = sum(slots).d ? rate(sum(slots)) : overall

  // Bar chart: rate above every bar; gold = above your average, gray = below, hatched = few calls; dial volume underneath
  const bars = (items, label, tip, { wide } = {}) => {
    const vals = items.map(c => c.d >= BT_MIN ? rate(c) : 0)
    const ceil = Math.ceil(Math.max(scopeRate * 1.3, ...vals, .05) * 10) / 10
    const maxD = Math.max(1, ...items.map(c => c.d))
    return el('div', { class: 'lx-chart' + (wide ? ' wide' : '') },
      el('div', { class: 'lx-plot' },
        [0, ceil / 2, ceil].map(t => el('div', { class: 'lx-grid', style: `bottom:${(t / ceil) * 100}%` }, el('span', { text: pct(t) }))),
        scopeRate ? el('div', { class: 'lx-avg', style: `bottom:${(scopeRate / ceil) * 100}%` }, el('span', { text: 'avg ' + pct(scopeRate) })) : null,
        el('div', { class: 'lx-bars' }, items.map((c, i) => {
          const r = rate(c), thin = c.d > 0 && c.d < BT_MIN, up = !thin && r >= scopeRate && c.d
          // Too few dials to judge: a short hatched placeholder instead of a misleading tall bar
          const h = !c.d ? 0 : thin ? 7 : Math.min(100, Math.max(1.5, (r / ceil) * 100))
          return el('div', { class: 'lx-col', tabindex: 0, style: `--h:${h}%`, 'aria-label': `${tip(i)}: ${c.d ? pct(r) + ' pickup, ' + c.p + ' of ' + c.d + ' dials' : 'no dials'}` },
            el('div', { class: 'lx-tip' }, el('b', { text: tip(i) }), el('span', { text: c.d ? `${pct(r)} pickup · ${c.p} of ${c.d} dials` : 'No dials yet' }), thin ? el('span', { text: 'Few calls — not enough to judge' }) : null),
            c.d ? el('div', { class: 'lx-val' + (thin ? ' thin' : ''), text: thin ? 'few' : pct(r) }) : null,
            el('div', { class: 'lx-bar' + (thin ? ' thin' : up ? ' up' : ' down'), style: `height:${h}%` }))
        }))),
      el('div', { class: 'lx-axis' }, items.map((_, i) => el('span', { text: label(i) }))),
      el('div', { class: 'lx-vol', 'aria-hidden': 'true' }, items.map(c => el('div', null, el('i', { style: `height:${c.d ? Math.max(2, (c.d / maxD) * 22) : 0}px` }), el('span', { text: c.d || '' })))))
  }

  const setRange = v => { BT.range = v; try { localStorage.setItem('btRange', v) } catch { } ; render({ soft: true }) }
  const pill = (on, text, fn) => el('button', { class: 'lx-pill' + (on ? ' on' : ''), onclick: fn }, text)
  const stat = (label, big, small) => el('div', { class: 'lx-stat' }, el('span', { text: label }), el('b', { text: big }), el('small', { text: small }))
  const scope = day === 'all' ? '' : ` · ${BT_DAYS[day]}`

  return el('section', { class: 'lux' },
    el('div', { class: 'lx-head' },
      el('div', null, el('div', { class: 'lx-eyebrow', text: 'Calls · Eastern time' }), el('h2', { text: 'Call windows' }), el('p', { class: 'lx-lede', text: 'When you actually get a person on the phone.' })),
      el('div', { class: 'lx-pills' }, pill(BT.range === '30', '30 days', () => setRange('30')), pill(BT.range === '90', '90 days', () => setRange('90')), pill(BT.range === 'all', 'All time', () => setRange('all')))),
    el('div', { class: 'lx-hero' },
      ringGauge(overall),
      el('div', { class: 'lx-stats' },
        stat('Best window' + scope, bestWin ? spanLbl(bestWin.i, 4) : '—', bestWin ? `${pct(rate(bestWin.c))} pickup · ${bestWin.c.p} of ${bestWin.c.d}` : 'Need more calls'),
        stat('Peak moment' + scope, peak ? slotLbl(BT_SLOTS[peak.i], { long: true }) : '—', peak ? `${pct(rate(peak.c))} pickup · ${peak.c.p} of ${peak.c.d}` : 'Need more calls'),
        stat('Dead zone' + scope, deadZone ? spanLbl(deadZone.i, 2) : '—', deadZone ? `${pct(rate(deadZone.c))} pickup · ${deadZone.c.p} of ${deadZone.c.d}` : 'Need more calls'),
        stat('Best day', bestDay ? BT_DAYS[bestDay.i] : '—', bestDay ? `${pct(rate(bestDay.c))} · ${bestDay.c.p} of ${bestDay.c.d}` : 'Need more calls'))),
    el('div', { class: 'lx-sub' },
      el('div', { class: 'lx-eyebrow', text: 'Pickup rate by half hour' }),
      el('div', { class: 'lx-pills' }, pill(day === 'all', 'All days', () => { BT.day = 'all'; render({ soft: true }) }), BT_DAYS.map((d, i) => pill(day === i, d, () => { BT.day = i; render({ soft: true }) })))),
    bars(slots, i => slotLbl(BT_SLOTS[i]), i => (day === 'all' ? 'All days' : BT_DAYS[day]) + ' · ' + spanLbl(i, 1)),
    el('div', { class: 'lx-legend' },
      el('span', null, el('i', { class: 'up' }), 'Above your average'), el('span', null, el('i', { class: 'down' }), 'Below average'),
      el('span', null, el('i', { class: 'thin' }), `Under ${BT_MIN} dials`), el('span', null, el('i', { class: 'vol' }), 'Dials made'), el('span', { class: 'muted', text: 'Hover any bar for the detail' })),
    el('div', { class: 'lx-sub' }, el('div', { class: 'lx-eyebrow', text: 'Pickup rate by day' })),
    bars(dayTot, i => BT_DAYS[i], i => BT_DAYS[i] + ' · all hours', { wide: true }),
    el('div', { class: 'lx-sub' }, el('div', { class: 'lx-eyebrow', text: 'Suggested call blocks · best two hours each day' })),
    el('div', { class: 'lx-blocks' }, blocks.map(b => el('div', null,
      el('span', { text: b.name }),
      el('b', { text: b.best ? spanLbl(b.best.i, 4) : '—' }),
      el('small', { text: b.best ? `${pct(rate(b.best.c))} · ${b.best.c.p} of ${b.best.c.d}` : 'Not enough calls yet' })))),
    el('details', { class: 'lx-table' }, el('summary', { text: 'Show every half hour as a table' }),
      el('div', { style: 'overflow-x:auto' }, el('table', null,
        el('thead', null, el('tr', null, el('th', { text: '' }), BT_DAYS.map(d => el('th', { text: d })), el('th', { text: 'All' }))),
        el('tbody', null, BT_SLOTS.map((m, s) => el('tr', null, el('th', { text: spanLbl(s, 1) }),
          grid.map(row => row[s]).concat([allSlots[s]]).map(c => el('td', { class: c.d && c.d < BT_MIN ? 'thin' : null, text: c.d ? `${pct(rate(c))} (${c.p}/${c.d})` : '—' })))))))),
    el('p', { class: 'lx-note', text: `Pickup = someone answered (spoke, talked, meeting set, asked not to call). Voicemails and no answers count as dials; wrong and disconnected numbers are left out. The best window needs 40+ dials, the dead zone and each day’s call block ${BT_TRUST}+, the peak ${BT_PEAK}+. Uses every Prospects dial plus calls logged on a contact the same day.` }))
}

function openGoalYear() {
  const inp = el('input', { type: 'date', value: goalYearStart() })
  const form = el('form', { class: 'stack', onsubmit: e => { e.preventDefault(); try { localStorage.setItem('goalYearStart', inp.value) } catch { } ; closeDrawer(); render({ soft: true }) } },
    el('h2', { text: 'Goal year' }), el('p', { class: 'muted', text: 'Your annual goals are measured over 12 months starting on this date.' }),
    el('label', { class: 'f' }, 'Year starts', inp), el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'submit' }, 'Save')))
  DRAWER.kind = null; showDrawer(form)
}
function yearSection() {
  const start = parse(goalYearStart()), end = new Date(start); end.setFullYear(end.getFullYear() + 1); end.setDate(end.getDate() - 1)
  const T = today(), frac = Math.max(0, Math.min(1, (T - start) / (end - start + 864e5)))
  const ndays = Math.max(0, Math.min(Math.round((T - start) / 864e5) + 1, 366))
  const tot = kpiSum(dayList(start, ndays))
  const weeksIn = Math.max(1, ndays / 7)
  const fmtv = (k, v) => k === 'income' ? money(v) : (v || 0).toLocaleString()
  const rows = YEAR_GOALS.map(([k, label, g]) => {
    const v = tot[k] || 0, pace = g.map(x => x * frac)
    const st = v >= pace[2] ? 'game' : v >= pace[1] ? 'hit' : v >= pace[0] ? 'pace' : 'miss'
    const w = Math.min(100, v / g[2] * 100)
    const drill = MEET_KINDS[k] ? () => openMeetingList(k, dayList(start, ndays), `${label} · goal year so far`) : null
    return el('tr', { class: drill ? 'click' : null, onclick: drill },
      el('td', { text: label + (drill ? '  ›' : '') }),
      el('td', { class: 'tot ' + st, text: fmtv(k, v) }),
      g.map(x => el('td', { text: fmtv(k, x) })),
      el('td', null, el('div', { class: 'ybar' }, el('i', { style: `width:${w}%` }), g.map(x => el('b', { style: `left:${x / g[2] * 100}%` })))),
      el('td', { class: 'muted', text: v >= g[1] ? 'target hit' : `${fmtv(k, Math.ceil(g[1] - v))} to target` }))
  })
  const ltc = tot.listing ? tot.closed / tot.listing : null
  const avgFee = tot.closed ? tot.income / tot.closed : null
  const callsWk = tot.dials / weeksIn
  return el('div', null,
    el('div', { class: 'section-title', text: `Year goals · ${fmt(ymd(start), { month: 'short', day: 'numeric', year: 'numeric' })} – ${fmt(ymd(end), { month: 'short', day: 'numeric', year: 'numeric' })} · ${Math.round(frac * 100)}% of the year gone` }),
    el('div', { class: 'card', style: 'overflow-x:auto' }, el('table', { class: 'kpi-table ytable' },
      el('thead', null, el('tr', null, ['', 'So far', 'Floor', 'Target', 'Game', 'Progress', ''].map(h => el('th', { text: h })))),
      el('tbody', null, rows,
        el('tr', null, el('td', { text: 'Calls per week (avg)' }), el('td', { class: 'tot ' + (callsWk >= 300 ? 'game' : callsWk >= 250 ? 'hit' : callsWk >= 200 ? 'pace' : 'miss'), text: Math.round(callsWk).toLocaleString() }), [200, 250, 300].map(x => el('td', { text: x })), el('td'), el('td')),
        el('tr', null, el('td', { text: 'Average net fee' }), el('td', { class: 'tot', text: avgFee ? money(avgFee) : '—' }), el('td', { text: '—' }), el('td', { text: money(20000) }), el('td', { text: money(20000) }), el('td'), el('td')),
        el('tr', null, el('td', { text: 'List-to-close ratio' }), el('td', { class: 'tot', text: ltc == null ? '—' : pct(ltc) }), [0, 1, 2].map(() => el('td', { text: '50%' })), el('td'), el('td'))))),
    el('p', { class: 'muted', style: 'font-size:12.5px', text: 'Colors compare where you are now with where each goal says you should be this far into the year.' }))
}
/* One-tap milestones on a contact (count toward KPIs, don't change the follow-up date) */
function milestoneBar(c) {
  const log = async (btn, label) => {
    let fee = ''
    if (label === 'Deal closed') { fee = prompt('Deal closed — your NET fee in dollars (e.g. 20000)', ''); if (fee === null) return; fee = fee.replace(/[^\d.]/g, '') }
    let extra = prompt(`${label} — add a note (optional)`, '')
    if (extra === null) return
    if (fee) extra = `net fee $${Number(fee).toLocaleString()}` + (extra.trim() ? ' — ' + extra.trim() : '')
    btn.disabled = true
    const { error } = await sb.from('conversations').insert({ contact_id: c.id, talked_on: ymd(today()), notes: label + (extra.trim() ? ' — ' + extra.trim() : '') })
    if (error) { toast(error.message); btn.disabled = false; return }
    if (label === 'Exclusive listing signed') for (const p of propsFor(c.id).filter(p => p.stage !== 'Dead')) await sb.from('properties').update({ stage: 'Listing', stage_updated_at: nowIso() }).eq('id', p.id)
    if (label === 'Strategic analysis delivered') for (const p of propsFor(c.id).filter(p => ['Prospect', 'Contacted', 'Meeting'].includes(p.stage))) await sb.from('properties').update({ stage: 'BOV', stage_updated_at: nowIso() }).eq('id', p.id)
    if (label === 'Contract signed') for (const p of propsFor(c.id).filter(p => p.stage === 'Listing')) await sb.from('properties').update({ stage: 'Under contract', stage_updated_at: nowIso() }).eq('id', p.id)
    if (label === 'Deal closed') for (const p of propsFor(c.id).filter(p => p.stage === 'Under contract')) await sb.from('properties').update({ stage: 'Closed', stage_updated_at: nowIso() }).eq('id', p.id)
    await Promise.all([loadTable('conversations'), loadTable('properties')])
    toast(label + ' logged'); render({ soft: true }); refreshDrawer(true)
  }
  return el('div', { class: 'milestones' },
    el('span', { class: 'muted', text: 'Milestones:' }),
    Object.values(KPI_KINDS).map(label => el('button', { class: 'btn small', onclick: e => log(e.currentTarget, label) }, '+ ' + label)))
}

/* ---------- Meetings (log meeting notes + KPI drill-down) ---------- */
const MEET_KINDS = { mheld: 'Meeting held', mset: 'Meeting set', m2: '2nd meeting' }
// Every meeting conversation of a kind on the given days — deduped one per contact per day, same as the KPI count
function meetingsOf(kind, days) {
  const set = new Set(days), seen = new Set()
  return [...S.convos]
    .filter(v => set.has(v.talked_on) && convKind(v.notes) === kind && !(kind === 'mset' && meetingRepeats().has(v.id)))
    .sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on)) || b.id - a.id)
    .filter(v => { const key = v.contact_id + '|' + v.talked_on; if (seen.has(key)) return false; seen.add(key); return true })
}
// The contact's other notes from that meeting (anything else logged the same day), so the card shows the full story
const sameDayNotes = v => S.convos.filter(x => x.contact_id === v.contact_id && x.talked_on === v.talked_on && x.id !== v.id && !isText(x.notes))
function meetingCard(v, { kindLabel } = {}) {
  const c = contactById(v.contact_id)
  if (!c) return null
  const tel = telHref(c.phone), props = propsFor(c.id)
  return el('div', { class: 'card meetcard' },
    el('div', { class: 'mc-head' },
      el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }),
      el('div', { style: 'flex:1;min-width:0' },
        el('div', { class: 'name' }, el('b', { text: c.name }), c.contact_type ? el('span', { class: 'tag ' + c.contact_type, text: c.contact_type }) : null),
        el('div', { class: 'muted', style: 'font-size:13px', text: [c.company, fmt(v.talked_on, LONG) + (kindLabel ? ' · ' + kindLabel : '')].filter(Boolean).join(' · ') })),
      tel ? el('a', { class: 'btn small', href: tel, text: c.phone }) : null),
    v.property_id && propLabel(v.property_id) ? el('div', { style: 'margin-top:8px' }, el('span', { class: 'retag', text: '🏢 Re: ' + propLabel(v.property_id) })) : null,
    props.length ? el('div', { class: 'mc-props' }, props.map(p => el('a', { class: 'chip' + (String(p.id) === String(v.property_id) ? ' on' : ''), onclick: () => openProperty(p.id) }, `${p.address || p.name}${p.stage ? ' · ' + p.stage : ''}`))) : null,
    el('div', { class: 'mc-notes', text: v.notes }),
    sameDayNotes(v).map(x => el('div', { class: 'mc-notes extra', text: x.notes })),
    c.next_follow_up ? el('div', { class: 'muted', style: 'font-size:13px;margin-top:8px', text: `Next: ${fmt(c.next_follow_up, LONG)}${c.next_time ? ' · ' + fmtTime(c.next_time) : ''}${c.next_note ? ' — ' + c.next_note : ''}` }) : null,
    el('div', { class: 'actions', style: 'margin-top:10px' },
      el('button', { class: 'btn small primary', onclick: () => openContact(c.id) }, 'Open contact card'),
      el('button', { class: 'btn small', onclick: () => openMeetingForm({ contactId: c.id }) }, '+ Add meeting notes'),
      el('button', { class: 'btn small ghost', onclick: e => { e.currentTarget.parentNode.nextSibling.classList.toggle('hidden') } }, 'Remove meeting')),
    el('div', { class: 'mc-remove hidden' },
      el('span', { class: 'muted', text: 'Why is it coming off? It stays in their history but stops counting in your meetings and KPIs.' }),
      el('div', { class: 'actions' },
        el('button', { class: 'btn small', onclick: e => removeMeeting(v, 'no-show', e.currentTarget) }, 'They didn’t show'),
        el('button', { class: 'btn small', onclick: e => removeMeeting(v, 'cancelled', e.currentTarget) }, 'It was cancelled'),
        el('button', { class: 'btn small', onclick: e => removeMeeting(v, 'duplicate', e.currentTarget) }, 'Duplicate'),
        el('button', { class: 'btn small', onclick: e => removeMeeting(v, 'just because', e.currentTarget) }, 'Just because'),
        el('button', { class: 'btn small ghost', onclick: e => e.currentTarget.closest('.mc-remove').classList.add('hidden') }, 'Keep it'))))
}
// Take a meeting off the Meetings tab (no-show or cancelled): the note is rewritten to "Meeting no-show/cancelled — …"
// so it stays in the contact's history but no longer counts as a meeting set/held, a 2nd meeting, or in the KPIs.
async function removeMeeting(v, reason, btn) {
  const c = contactById(v.contact_id)
  const kind = convKind(v.notes)
  if (!c || !['mset', 'mheld'].includes(kind)) return
  if (btn) btn.disabled = true
  // Same meeting logged more than once that day, plus any older-style "Meeting set" rows that were just reschedules of it
  const reps = meetingRepeats()
  const mine = S.convos.filter(x => x.contact_id === c.id).sort((a, b) => String(a.talked_on).localeCompare(String(b.talked_on)) || a.id - b.id)
  const dup = reason === 'duplicate' // a duplicate takes off just this entry; the real meeting stays
  const ids = new Set(dup ? [] : mine.filter(x => x.talked_on === v.talked_on && convKind(x.notes) === kind).map(x => x.id))
  ids.add(v.id)
  if (kind === 'mset' && !dup) {
    for (const x of mine) {
      if (x.talked_on < v.talked_on || (x.talked_on === v.talked_on && x.id <= v.id)) continue
      const k = convKind(x.notes)
      if (k === 'mheld') break
      if (k === 'mset') { if (reps.has(x.id)) ids.add(x.id); else break }
    }
  }
  const label = reason === 'no-show' ? 'Meeting no-show' : reason === 'cancelled' ? 'Meeting cancelled' : reason === 'duplicate' ? 'Meeting removed (duplicate)' : 'Meeting removed'
  const stamp = fmt(ymd(today()), { month: 'short', day: 'numeric' })
  for (const x of S.convos.filter(x => ids.has(x.id))) {
    const notes = `${label} — removed from meetings ${stamp}. Was: ${x.notes}`
    const { error } = await sb.from('conversations').update({ notes }).eq('id', x.id)
    if (error) { toast('Couldn’t remove the meeting: ' + error.message); if (btn) btn.disabled = false; return }
    x.notes = notes
  }
  // If that meeting is still their next step, swap it for a call to reschedule (next business day)
  if (['no-show', 'cancelled'].includes(reason) && /^meeting/i.test(c.next_note || '')) {
    const next = ymd(addBusinessDays(today(), 1))
    const upd = { next_follow_up: next, next_time: null, next_note: `Reschedule meeting (${reason})`, updated_at: nowIso() }
    await sb.from('contacts').update(upd).eq('id', c.id)
    Object.assign(c, upd)
  }
  _MREP = null; _RM = null
  toast(`${c.name}: meeting removed (${reason})`)
  await Promise.all([loadTable('conversations'), loadTable('contacts')]).catch(() => {})
  _MREP = null; _RM = null
  render({ soft: true }); refreshDrawer(true)
}
// Drawer opened from a KPI: everyone you met with in that period, with their card and the meeting notes
function openMeetingList(kind, days, title) {
  const dset = new Set(days)
  const rows = kind === 'm2' ? repeatMeetings().filter(r => dset.has(r.v.talked_on)) : meetingsOf(kind, days).map(v => ({ v }))
  DRAWER.kind = 'meetings'; DRAWER.id = null
  showDrawer(el('div', null,
    el('h2', { text: title }),
    el('p', { class: 'muted', text: rows.length ? `${rows.length} ${rows.length === 1 ? 'person' : 'people'}` : 'No meetings logged in this period.' }),
    el('div', { class: 'stack' }, rows.map(r => meetingCard(r.v, { kindLabel: r.label })))))
}
// Follow-up meetings: anything set or held with someone you've already met with once
const ordinal = n => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th')
let _RM = null
async function toggleSecond(v, btn) {
  if (btn) btn.disabled = true
  const tags = (v.tags || []).includes(SECOND) ? (v.tags || []).filter(t => t !== SECOND) : [...(v.tags || []), SECOND]
  const { error } = await sb.from('conversations').update({ tags }).eq('id', v.id)
  if (error) { toast(error.message); if (btn) btn.disabled = false; return }
  const prevTags = v.tags || []
  v.tags = tags; _RM = null; KIDX = null
  pushUndo('2nd meeting tag', async () => { okq(await sb.from('conversations').update({ tags: prevTags }).eq('id', v.id)); v.tags = prevTags })
  toast(tags.includes(SECOND) ? 'Tagged as a 2nd meeting' : '2nd meeting tag removed')
  render({ soft: true }); if (DRAWER.kind) refreshDrawer(true)
}
function repeatMeetings() {
  const rmKey = `${S.convos.length}|${S.convos[S.convos.length - 1]?.id || 0}|${S.convos.filter(v => (v.tags || []).includes(SECOND)).length}`
  if (_RM && _RM.key === rmKey) return _RM.out
  const reps = meetingRepeats(), by = new Map(), out = []
  for (const v of S.convos) { const k = convKind(v.notes); if ((k === 'mheld' || k === 'mset') && !reps.has(v.id)) (by.get(v.contact_id) || by.set(v.contact_id, []).get(v.contact_id)).push([v, k]) }
  for (const list of by.values()) {
    let held = 0, heldDays = new Set()
    for (const [v, k] of list.sort((a, b) => String(a[0].talked_on).localeCompare(String(b[0].talked_on)) || a[0].id - b[0].id)) {
      if (k === 'mheld') { if (heldDays.has(v.talked_on)) continue; heldDays.add(v.talked_on); held++; if (held >= 2) out.push({ v, label: `${ordinal(held)} meeting held` }) }
      else if (held >= 1) out.push({ v, label: `${ordinal(held + 1)} meeting set` })
    }
  }
  // Meetings you tagged "2nd meeting" yourself always count, even if the CRM wouldn't have spotted them
  const have = new Set(out.map(r => r.v.id))
  for (const v of S.convos) if ((v.tags || []).includes(SECOND) && !have.has(v.id) && !reps.has(v.id)) { const k = convKind(v.notes); if (k === 'mheld' || k === 'mset') out.push({ v, label: k === 'mheld' ? '2nd meeting held' : '2nd meeting set' }) }
  out.sort((a, b) => String(b.v.talked_on).localeCompare(String(a.v.talked_on)) || b.v.id - a.v.id)
  _RM = { key: rmKey, out }; return out
}
// 2nd meetings tab: every 2nd (or later) meeting — tagged by you or spotted automatically — plus who's lined up for one
function secondView() {
  const rows = repeatMeetings()
  const T = ymd(today()), yr = String(today().getFullYear())
  const upcoming = S.contacts.filter(c => c.next_follow_up && c.next_follow_up >= T && /^meeting \(2nd\)/i.test(c.next_note || '')).sort(byWhen)
  const props = S.convos.filter(v => convKind(v.notes) === 'bov').sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on)) || b.id - a.id)
  const sec = S.secTab || 'second', setSec = t => { S.secTab = t; render({ soft: true }) }
  const n2y = rows.filter(r => String(r.v.talked_on).startsWith(yr)).length, npy = props.filter(v => String(v.talked_on).startsWith(yr)).length
  const secondPart = () => el('div', null,
    upcoming.length ? el('div', null, el('div', { class: 'section-title', text: 'Coming up' }),
      el('div', { class: 'card' }, el('ul', { class: 'list' }, upcoming.map(c => el('li', { class: 'item', onclick: () => openContact(c.id) },
        el('div', { class: 'who' }, el('div', { class: 'name', text: c.name }), el('div', { class: 'sub', text: `${fmt(c.next_follow_up, { weekday: 'short', month: 'short', day: 'numeric' })}${c.next_time ? ' · ' + fmtTime(c.next_time) : ''} · ${c.next_note}` })), el('span', { class: 'muted', text: 'Open ›' })))))) : null,
    el('div', { class: 'section-title', text: '2nd meetings — delivered & set' }),
    rows.length ? el('div', { class: 'stack' }, rows.map(r => meetingCard(r.v, { kindLabel: r.label })))
      : el('div', { class: 'card empty', text: 'No 2nd meetings yet. Log one with “+ Log 2nd meeting”, or open a contact and tap “Tag as 2nd meeting” on a meeting in their history.' }),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin-top:12px', text: 'Counted in KPIs as “2nd meetings”. A meeting counts if you tag it, or automatically when it’s another meeting with someone you’ve already met.' }))
  const propPart = () => el('div', null,
    el('div', { class: 'section-title', text: 'Proposals delivered' }),
    props.length ? el('div', { class: 'stack' }, props.map(v => { const c = contactById(v.contact_id); const p = v.property_id ? propsFor(v.contact_id).find(x => String(x.id) === String(v.property_id)) : c && primaryProp(c)
      return el('div', { class: 'card mcard' },
        el('div', { class: 'mc-head' }, c ? el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }) : null,
          el('div', null, el('div', { class: 'name', text: c?.name || 'Contact' }), el('div', { class: 'sub muted', text: `${fmt(v.talked_on, LONG)} · Proposal delivered` }))),
        p?.address ? el('a', { class: 'call-addr', href: mapLink(p), target: '_blank', rel: 'noopener', text: '📍 ' + [p.address, p.city].filter(Boolean).join(', ') }) : null,
        String(v.notes).replace(/^[^—]*—\s*/, '') !== String(v.notes) ? el('div', { class: 'mc-notes', text: String(v.notes).replace(/^[^—]*—\s*/, '') }) : null,
        c?.next_follow_up ? el('div', { class: 'muted', style: 'font-size:13px', text: `Next: ${fmt(c.next_follow_up, LONG)}${c.next_time ? ' · ' + fmtTime(c.next_time) : ''}${c.next_note ? ' — ' + c.next_note : ''}` }) : null,
        el('div', { class: 'actions' }, c ? el('button', { class: 'btn small primary', onclick: () => openContact(c.id) }, 'Open contact card') : null))
    })) : el('div', { class: 'card empty', text: 'No proposals logged yet. Use “+ Log proposal delivered”, or the “+ Strategic analysis delivered” milestone on a contact.' }),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin-top:12px', text: 'Counted in KPIs as “Proposals (strategic analyses)”. Logging one moves the building to the BOV stage on your pipeline.' }))
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: '2nd meetings / Proposals' }), el('p', { class: 'muted', text: `${yr}: ${n2y} 2nd meeting${n2y === 1 ? '' : 's'} · ${npy} proposal${npy === 1 ? '' : 's'} delivered` })),
      el('div', { class: 'actions' },
        el('button', { class: 'btn' + (sec === 'second' ? ' primary' : ''), onclick: () => openMeetingForm({ second: true }) }, '+ Log 2nd meeting'),
        el('button', { class: 'btn' + (sec === 'props' ? ' primary' : ''), onclick: openProposalForm }, '+ Log proposal delivered'))),
    el('div', { class: 'filters' },
      el('button', { class: 'chip' + (sec === 'second' ? ' on' : ''), onclick: () => setSec('second') }, `2nd meetings (${rows.length})`),
      el('button', { class: 'chip' + (sec === 'props' ? ' on' : ''), onclick: () => setSec('props') }, `Proposals delivered (${props.length})`)),
    sec === 'props' ? propPart() : secondPart())
}
/* ---------- Proposals (piggy bank) ----------
   Every proposal delivered, with the fee it's worth. The piggy bank is the total fee on proposals still open. */
const FEE_PCT = 6 // starting fee % on a new proposal; each proposal keeps its own
const PIG = { last: 0 } // amount showing now, so a change counts from the old total to the new one
const feeOf = p => p.fee == null || p.fee === '' ? null : Number(p.fee)
const SIGNED_STAGES = ['Listing', 'Under contract', 'Closed']
// Won / Lost comes from the proposal, or from the building's pipeline stage if it has moved on since
function proposalStatus(p) {
  if (p.status !== 'Open') return p.status
  const st = propById(p.property_id)?.stage
  return SIGNED_STAGES.includes(st) ? 'Won' : st === 'Dead' ? 'Lost' : 'Open'
}
// A note only counts as contact if it says he reached out ("Sent a text…"), not if it's a reminder to himself
const TOUCH_RE = /\b(sent|texted|emailed|e-mailed|mailed|called|spoke|talked|met|voicemail|replied)\b|^holiday text|^meeting (rescheduled|confirmed|moved|changed|cancel)/i
const isTouch = v => convKind(v.notes) !== 'note' || TOUCH_RE.test(noteBody(v.notes))
function lastContacted(cid) {
  const T = ymd(today())
  return [contactById(cid)?.last_contact, ...S.convos.filter(v => v.contact_id === cid && isTouch(v)).map(v => v.talked_on),
    ...S.proposals.filter(p => p.contact_id === cid).map(p => p.delivered_on)]
    .filter(d => d && String(d).slice(0, 10) <= T).map(d => String(d).slice(0, 10)).sort().pop() || null
}
const agoText = d => { const n = daysBetween(parse(d), today()); return n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago` }
// Delivered proposals logged on a contact that have no row here yet (e.g. from the milestone button)
function untrackedProposals() {
  const seen = new Set()
  return S.convos.filter(v => convKind(v.notes) === 'bov' && !S.proposals.some(p => p.contact_id === v.contact_id && (!v.property_id || !p.property_id || String(p.property_id) === String(v.property_id))))
    .sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on)))
    .filter(v => { const k = v.contact_id + '|' + (v.property_id || ''); if (seen.has(k)) return false; seen.add(k); return true })
}
/* Fee after splits: what Cole keeps. Type the % or the dollars and the other fills in. */
const netOf = p => p.net_fee == null || p.net_fee === '' ? null : Number(p.net_fee)
const netFrom = (fee, split) => fee == null || split == null ? null : Math.round(fee * split / 100)
const SPLIT = { draft: {}, all: '' } // half-typed values, so a live refresh doesn't wipe them
async function saveSplits(changes, label) {
  const old = changes.map(([p]) => [p.id, { split_pct: p.split_pct ?? null, net_fee: p.net_fee ?? null }])
  const put = list => Promise.all(list.map(([id, row]) => sb.from('proposals').update({ ...row, updated_at: nowIso() }).eq('id', id).then(okq)))
  try {
    await put(changes.map(([p, row]) => [p.id, row]))
    pushUndo(label, async () => { await put(old); await loadTable('proposals') })
    await loadTable('proposals'); toast('Saved')
  } catch (x) { await loadTable('proposals').catch(() => { }); toast(x.message || String(x)) }
  render({ soft: true })
}
function splitInput(p, field) {
  const key = field + p.id, isPct = field === 'split_pct', cur = p[field]
  const shown = cur == null ? '' : isPct ? String(+Number(cur)) : Math.round(Number(cur)).toLocaleString()
  const commit = () => {
    if (!(key in SPLIT.draft)) return
    const raw = SPLIT.draft[key].replace(/[$,%\s]/g, ''); delete SPLIT.draft[key]
    const v = raw === '' ? null : Number(raw), fee = feeOf(p)
    if (v != null && (!Number.isFinite(v) || v < 0 || (isPct && v > 100))) { toast(isPct ? 'Enter a percent from 0 to 100' : 'Enter a dollar amount'); render({ soft: true }); return }
    if (v === (cur == null ? null : Number(cur))) { render({ soft: true }); return }
    saveSplits([[p, isPct ? { split_pct: v, net_fee: netFrom(fee, v) } : { net_fee: v, split_pct: v != null && fee > 0 && v <= fee ? +(v / fee * 100).toFixed(3) : null }]], 'fee after splits')
  }
  return el('input', { class: 'sp-in', inputmode: 'decimal', 'data-keep': key, 'aria-label': isPct ? 'Your split %' : 'Your fee after splits', placeholder: isPct ? '%' : '$', value: SPLIT.draft[key] ?? shown,
    oninput: e => { SPLIT.draft[key] = e.target.value },
    onkeydown: e => { if (e.key === 'Enter') e.target.blur() },
    onblur: e => { const n = e.target; setTimeout(() => { if (n.isConnected) commit() }, 0) } }) // still on the page = he left the box, not a refresh
}
function splitsPart(open) {
  const all = el('input', { class: 'sp-in', inputmode: 'decimal', placeholder: '%', 'data-keep': 'spall', 'aria-label': 'Split % for every open proposal', value: SPLIT.all, oninput: e => { SPLIT.all = e.target.value } })
  const apply = e => {
    e.preventDefault()
    const v = parseFloat(SPLIT.all), rows = open.filter(p => feeOf(p) != null)
    if (!(v >= 0 && v <= 100)) { toast('Enter a percent from 0 to 100'); return }
    if (!rows.length) { toast('Add a fee to a proposal first'); return }
    SPLIT.all = ''; SPLIT.draft = {}; document.activeElement?.blur() // so Ctrl+Z undoes the split, not the typing
    saveSplits(rows.map(p => [p, { split_pct: v, net_fee: netFrom(feeOf(p), v) }]), 'split on all proposals')
  }
  return [
    el('div', { class: 'section-title', text: 'Fee after splits · open proposals' }),
    el('form', { class: 'sp-all', onsubmit: apply }, el('span', { class: 'muted', text: 'Same split on all of them? You keep' }), all, el('span', { class: 'muted', text: '%' }), el('button', { class: 'btn small', type: 'submit' }, 'Apply to all')),
    el('div', { class: 'card' }, open.length ? el('ul', { class: 'list' }, open.map(p => { const c = contactById(p.contact_id), b = propById(p.property_id), fee = feeOf(p)
      return el('li', { class: 'item prow sprow' },
        el('div', { class: 'who' }, el('div', { class: 'name', text: b ? [b.address, b.city].filter(Boolean).join(', ') : c?.name || 'Proposal' }), el('div', { class: 'sub', text: b ? c?.name || '' : '' })),
        el('div', { class: 'sp-f' }, el('small', { text: 'Full fee' }), fee != null ? el('b', { text: money(fee) }) : el('button', { class: 'btn small', onclick: () => openProposalEdit(p) }, 'Add fee')),
        el('label', { class: 'sp-f' }, el('small', { text: 'You keep %' }), splitInput(p, 'split_pct')),
        el('label', { class: 'sp-f net' }, el('small', { text: 'After splits $' }), splitInput(p, 'net_fee'))) })) : el('div', { class: 'empty', text: 'No open proposals.' }))]
}
function piggyBank(total, label = 'OPEN FEES') {
  const wrap = el('div', { class: 'piggy', role: 'img', 'aria-label': `Piggy bank: ${money(total)} ${label.toLowerCase()}` })
  wrap.innerHTML = `<svg viewBox="-10 -5 440 325" aria-hidden="true">
    <g class="pg-neon">
      <path d="M246 72c2-24 20-42 46-46 7 20 5 40-5 57M313 95c10-14 25-26 22-54-16 0-31 8-40 22"/>
      <path d="M313 95c23 15 39 33 46 51M356 210c-10 22-30 42-58 56v32a8 8 0 0 1-8 8h-32a8 8 0 0 1-8-8v-14c-28 6-62 6-90 0v14a8 8 0 0 1-8 8h-32a8 8 0 0 1-8-8v-38C70 238 45 209 45 176 45 114 117 64 205 64c14 0 28 1 41 4"/>
      <ellipse cx="374" cy="178" rx="23" ry="33"/>
      <path d="M371 166v9M371 183v9M167 82h76M330 218c6 5 13 6 20 4"/>
      <path d="M45 172c-22-1-31-21-19-31 11-8 23 5 13 13-7 5-15 0-15-7"/>
      <circle cx="322" cy="140" r="4"/>
    </g>
    <g class="pg-neon"><g class="pg-coin"><circle cx="205" cy="32" r="21"/><path d="M212 25c-3-4-14-4-14 2 0 7 14 4 14 11 0 6-11 6-14 2M205 19v26"/></g></g>
    <text class="pg-amt" x="192" y="192" text-anchor="middle"></text>
    <text class="pg-lbl" x="192" y="221" text-anchor="middle">${label}</text>
  </svg>`
  const amt = wrap.querySelector('.pg-amt'), from = PIG.last
  amt.setAttribute('font-size', money(total).length > 10 ? 38 : money(total).length > 8 ? 46 : 54)
  const show = v => { amt.textContent = money(v) }
  PIG.last = total
  if (REDUCED || from === total) { show(total); return wrap }
  if (total > from) wrap.classList.add('drop')
  const t0 = performance.now()
  const step = t => { const k = Math.max(0, Math.min(1, (t - t0) / 1100)); show(from + (total - from) * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step) }
  show(from); requestAnimationFrame(step)
  return wrap
}
async function setProposalStatus(p, status) {
  const before = p.status, prop = propById(p.property_id), stage = prop?.stage
  try {
    okq(await sb.from('proposals').update({ status, updated_at: nowIso() }).eq('id', p.id))
    // Keep the pipeline in step: won = listing; reopening pulls a signed or dead building back to BOV
    const to = status === 'Won' && !SIGNED_STAGES.includes(stage) ? 'Listing' : status === 'Open' && (SIGNED_STAGES.includes(stage) || stage === 'Dead') ? 'BOV' : null
    const moved = prop && to
    if (moved) okq(await sb.from('properties').update({ stage: to, stage_updated_at: nowIso(), updated_at: nowIso() }).eq('id', prop.id))
    pushUndo(`proposal ${status.toLowerCase()}`, async () => {
      okq(await sb.from('proposals').update({ status: before, updated_at: nowIso() }).eq('id', p.id))
      if (moved) okq(await sb.from('properties').update({ stage, stage_updated_at: nowIso(), updated_at: nowIso() }).eq('id', prop.id))
      await Promise.all([loadTable('proposals'), loadTable('properties')])
    })
    await Promise.all([loadTable('proposals'), loadTable('properties')])
    toast(status === 'Won' ? 'Won — nice work' : status === 'Lost' ? 'Marked lost' : 'Back in the piggy bank')
  } catch (x) { toast(x.message || String(x)) }
  render({ soft: true })
}
// Price, fee % and fee $: price or % fills in the fee; typing a fee works the % back out
function feeFields(p = {}) {
  const price = el('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', value: p.price ?? '', placeholder: '2000000' })
  const pct = el('input', { type: 'number', min: 0, max: 100, step: 'any', inputmode: 'decimal', value: p.fee_pct ?? (p.fee != null ? '' : FEE_PCT) })
  const fee = el('input', { type: 'number', min: 0, step: 'any', inputmode: 'decimal', value: p.fee ?? '', placeholder: 'Fills in from price × %' })
  const calc = () => { fee.value = price.value !== '' && pct.value !== '' ? Math.round(Number(price.value) * Number(pct.value) / 100) : '' }
  price.addEventListener('input', () => { if (pct.value !== '') calc() }); pct.addEventListener('input', calc)
  fee.addEventListener('input', () => { pct.value = Number(price.value) > 0 && fee.value !== '' ? +(Number(fee.value) / Number(price.value) * 100).toFixed(3) : '' })
  const n = i => i.value === '' ? null : Number(i.value)
  return {
    node: el('div', { class: 'stack' }, el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Proposed price ($)', price), el('label', { class: 'f' }, 'Fee %', pct)), el('label', { class: 'f' }, 'Fee ($) — goes in the piggy bank', fee)),
    values: () => ({ price: n(price), fee_pct: n(pct), fee: n(fee) }),
  }
}
// Edit a proposal, or add one that was already logged on the contact (no id yet)
function openProposalEdit(p) {
  const c = contactById(p.contact_id)
  const about = propertyPicker(p.contact_id, p.property_id)
  if (p.id && !p.property_id) about.value = ''
  const cur = propById(p.property_id)
  if (cur?.stage === 'Dead') { about.append(el('option', { value: cur.id, text: [cur.address, cur.city].filter(Boolean).join(', ') })); about.value = cur.id }
  const date = el('input', { type: 'date', value: p.delivered_on || '' })
  const notes = el('textarea', { rows: 4, text: p.notes || '' })
  const ff = feeFields(p), err = el('div', { class: 'err' }), save = el('button', { class: 'btn primary', type: 'submit' }, 'Save')
  DRAWER.kind = null
  showDrawer(el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault(); save.disabled = true
    const fees = ff.values()
    if (p.split_pct != null) fees.net_fee = netFrom(fees.fee, Number(p.split_pct)) // keep the after-splits fee in step
    const row = { ...fees, property_id: about.value || null, delivered_on: date.value || null, notes: notes.value.trim() || null, updated_at: nowIso() }
    const { error } = p.id ? await sb.from('proposals').update(row).eq('id', p.id) : await sb.from('proposals').insert({ ...row, contact_id: p.contact_id })
    if (error) { err.textContent = error.message; save.disabled = false; return }
    await loadTable('proposals'); toast('Proposal saved'); closeDrawer(); render({ soft: true })
  } },
    el('h2', { text: p.id ? 'Edit proposal' : 'Add to the piggy bank' }), el('div', { class: 'muted', text: c?.name || '' }),
    el('label', { class: 'f' }, 'Building', about), ff.node, el('label', { class: 'f' }, 'Date delivered', date), el('label', { class: 'f' }, 'Notes', notes),
    err, el('div', { class: 'actions' }, save,
      p.id ? el('button', { class: 'btn danger', type: 'button', onclick: async () => {
        if (!confirm('Remove this proposal from the list? The contact and call history stay.')) return
        const { error } = await sb.from('proposals').delete().eq('id', p.id)
        if (error) { err.textContent = error.message; return }
        const { id, ...copy } = p
        pushUndo('removed proposal', async () => { okq(await sb.from('proposals').insert(copy)); await loadTable('proposals') })
        await loadTable('proposals'); closeDrawer(); toast('Proposal removed'); render({ soft: true })
      } }, 'Remove') : null)))
}
function proposalRow(p) {
  const c = contactById(p.contact_id), b = propById(p.property_id), st = proposalStatus(p), fee = feeOf(p), last = lastContacted(p.contact_id)
  const stop = fn => e => { e.stopPropagation(); fn() }
  return el('li', { class: 'item prow', onclick: () => c && openContact(c.id) },
    el('div', { class: 'who' },
      el('div', { class: 'name' }, b ? [b.address, b.city].filter(Boolean).join(', ') : c?.name || 'Proposal', st !== 'Open' ? el('span', { class: 'tag', text: st }) : null),
      el('div', { class: 'sub', text: [b ? c?.name : null, p.delivered_on ? 'Delivered ' + fmt(p.delivered_on) : null, p.price != null ? moneyShort(p.price) + (p.fee_pct != null ? ` × ${+Number(p.fee_pct)}%` : '') : null].filter(Boolean).join(' · ') || '—' })),
    el('div', { class: 'pr-last' }, el('small', { text: 'Last contacted' }), el('b', { text: last ? fmt(last) : '—' }), last ? el('span', { class: daysBetween(parse(last), today()) > 30 ? 'late' : 'muted', text: agoText(last) }) : null),
    el('div', { class: 'pr-fee' }, fee != null ? el('b', { text: money(fee) }) : el('button', { class: 'btn small primary', onclick: stop(() => openProposalEdit(p)) }, 'Add fee')),
    el('div', { class: 'pr-act' },
      el('button', { class: 'btn small', onclick: stop(() => openProposalEdit(p)) }, 'Edit'),
      st === 'Open' ? [el('button', { class: 'btn small', onclick: stop(() => setProposalStatus(p, 'Won')) }, 'Won'), el('button', { class: 'btn small', onclick: stop(() => setProposalStatus(p, 'Lost')) }, 'Lost')]
        : el('button', { class: 'btn small', onclick: stop(() => setProposalStatus(p, 'Open')) }, 'Reopen')))
}
function proposalsView() {
  const key = new Map(S.proposals.map(p => [p.id, lastContacted(p.contact_id) || '']))
  const rows = [...S.proposals].sort((a, b) => key.get(a.id).localeCompare(key.get(b.id)) || a.id - b.id) // coldest first
  const open = rows.filter(p => proposalStatus(p) === 'Open'), done = rows.filter(p => proposalStatus(p) !== 'Open')
  const total = open.reduce((s, p) => s + (feeOf(p) || 0), 0), noFee = open.filter(p => feeOf(p) == null).length
  const loose = untrackedProposals()
  const sec = S.propTab || 'list', setSec = t => { S.propTab = t; render({ soft: true }) }
  const net = open.reduce((s, p) => s + (netOf(p) || 0), 0), hasNet = open.some(p => netOf(p) != null), noNet = open.filter(p => netOf(p) == null).length
  const cap = [`${open.length} open proposal${open.length === 1 ? '' : 's'}`]
  if (sec === 'splits') { if (noNet) cap.push(`${noNet} still need${noNet === 1 ? 's' : ''} your split`) }
  else { if (noFee) cap.push(`${noFee} still need${noFee === 1 ? 's' : ''} a fee`); if (hasNet) cap.push(`${money(net)} after splits`) }
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'Proposals' }), el('p', { class: 'muted', text: 'Fees out there for the taking' })),
      el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: openProposalForm }, '+ Log proposal'))),
    el('div', { class: 'filters' },
      el('button', { class: 'chip' + (sec === 'list' ? ' on' : ''), onclick: () => setSec('list') }, `Proposals (${open.length})`),
      el('button', { class: 'chip' + (sec === 'splits' ? ' on' : ''), onclick: () => setSec('splits') }, 'Fee after splits')),
    el('div', { class: 'card piggy-card' }, sec === 'splits' ? piggyBank(net, 'AFTER SPLITS') : piggyBank(total), el('p', { class: 'muted', text: cap.join(' · ') })),
    sec === 'splits' ? splitsPart(open) : [
    el('div', { class: 'section-title', text: 'Open proposals · longest since contact first' }),
    el('div', { class: 'card' }, open.length ? el('ul', { class: 'list' }, open.map(proposalRow)) : el('div', { class: 'empty', text: 'No open proposals. Tap “+ Log proposal” after you deliver one.' })),
    loose.length ? [el('div', { class: 'section-title', text: 'Delivered, not in the piggy bank yet' }),
      el('div', { class: 'card' }, el('ul', { class: 'list' }, loose.map(v => { const b = propById(v.property_id) || primaryProp({ id: v.contact_id })
        const add = () => openProposalEdit({ contact_id: v.contact_id, property_id: b?.id, delivered_on: String(v.talked_on).slice(0, 10), price: b?.est_value ?? undefined, fee: b?.est_value ? Math.round(b.est_value * FEE_PCT / 100) : undefined, fee_pct: FEE_PCT })
        return el('li', { class: 'item', onclick: add }, el('div', { class: 'who' }, el('div', { class: 'name', text: contactById(v.contact_id)?.name || 'Contact' }), el('div', { class: 'sub', text: [b?.address, 'Delivered ' + fmt(v.talked_on)].filter(Boolean).join(' · ') })), el('button', { class: 'btn small primary' }, 'Add fee')) })))] : null,
    done.length ? [el('div', { class: 'section-title', text: 'Won & lost' }), el('div', { class: 'card' }, el('ul', { class: 'list' }, done.map(proposalRow)))] : null])
}
function openProposalForm() {
  const who = contactSelect('')
  who.firstChild.textContent = '— Who got the proposal —'
  const date = el('input', { type: 'date', value: ymd(today()) })
  const aboutWrap = el('label', { class: 'f' }, 'Building')
  let about = propertyPicker('')
  aboutWrap.append(about); aboutWrap.classList.add('hidden')
  who.addEventListener('change', () => { const n = propertyPicker(who.value); about.replaceWith(n); about = n; aboutWrap.classList.toggle('hidden', !propsFor(who.value).length) })
  const ff = feeFields()
  const note = el('textarea', { rows: 4, placeholder: 'How it went, pricing you showed, their reaction, next step…' })
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary', type: 'submit' }, 'Save')
  DRAWER.kind = null
  showDrawer(el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault()
    const c = contactById(who.value); if (!c) { err.textContent = 'Pick the contact.'; return }
    save.disabled = true
    const { data: ins, error } = await sb.from('conversations').insert({ contact_id: c.id, talked_on: date.value, property_id: about.value || null, notes: 'Strategic analysis delivered' + (note.value.trim() ? ' — ' + note.value.trim() : '') }).select('id').single()
    if (error) { err.textContent = error.message; save.disabled = false; return }
    const { data: pr, error: e2 } = await sb.from('proposals').insert({ ...ff.values(), contact_id: c.id, property_id: about.value || null, delivered_on: date.value || null, notes: note.value.trim() || null }).select('id').single()
    if (e2) { await sb.from('conversations').delete().eq('id', ins.id); err.textContent = e2.message; save.disabled = false; return }
    const moved = propsFor(c.id).filter(p => (about.value ? String(p.id) === String(about.value) : true) && ['Prospect', 'Contacted', 'Meeting'].includes(p.stage))
    for (const p of moved) await sb.from('properties').update({ stage: 'BOV', stage_updated_at: nowIso() }).eq('id', p.id)
    pushUndo(`proposal for ${c.name}`, async () => {
      okq(await sb.from('proposals').delete().eq('id', pr.id))
      okq(await sb.from('conversations').delete().eq('id', ins.id))
      for (const p of moved) okq(await sb.from('properties').update({ stage: p.stage, stage_updated_at: nowIso() }).eq('id', p.id))
      await Promise.all([loadTable('conversations'), loadTable('properties'), loadTable('proposals')])
    })
    await Promise.all([loadTable('conversations'), loadTable('properties'), loadTable('proposals')])
    toast('Proposal logged for ' + c.name); S.secTab = 'props'; closeDrawer(); render({ soft: true })
  } },
    el('h2', { text: 'Log a proposal delivered' }),
    el('label', { class: 'f' }, 'Contact', who), el('label', { class: 'f' }, 'Date delivered', date), aboutWrap, ff.node,
    el('label', { class: 'f' }, 'Notes', note), err, el('div', { class: 'actions' }, save)))
}
function meetingsView() {
  const T = ymd(today())
  const upcoming = S.contacts.filter(c => c.next_follow_up && c.next_follow_up >= T && /^meeting/i.test(c.next_note || '')).sort(byWhen)
  const all = [...S.convos].filter(v => ['mheld', 'mset'].includes(convKind(v.notes)))
  const days = [...new Set(all.map(v => v.talked_on))]
  const held = meetingsOf('mheld', days), set = meetingsOf('mset', days)
  const [tab, setTab] = [S.meetTab || 'held', t => { S.meetTab = t; render({ soft: true }) }]
  const second = repeatMeetings()
  const list = tab === 'held' ? held : tab === 'set' ? set : null
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'Meetings' }), el('p', { class: 'muted', text: `${held.length} held · ${set.length} set · ${second.length} 2nd meetings · ${upcoming.length} coming up` })),
      el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: () => openMeetingForm({}) }, '+ Log meeting'))),
    el('div', { class: 'section-title', text: `Coming up (${upcoming.length})` }),
    el('div', { class: 'card' }, upcoming.length ? el('ul', { class: 'list' }, upcoming.map(c => contactRow(c))) : el('div', { class: 'empty', text: 'No meetings on the books.' })),
    el('div', { class: 'filters', style: 'margin-top:18px' },
      el('button', { class: 'chip' + (tab === 'held' ? ' on' : ''), onclick: () => setTab('held') }, `Meetings held (${held.length})`),
      el('button', { class: 'chip' + (tab === 'set' ? ' on' : ''), onclick: () => setTab('set') }, `Meetings set (${set.length})`),
      el('button', { class: 'chip' + (tab === 'second' ? ' on' : ''), onclick: () => setTab('second') }, `2nd meetings (${second.length})`)),
    tab === 'second'
      ? el('div', { class: 'stack', style: 'margin-top:10px' }, second.length ? second.map(r => meetingCard(r.v, { kindLabel: r.label })) : el('div', { class: 'card empty', text: 'No 2nd meetings yet — they show up here when you set or hold another meeting with someone you’ve already met.' }))
      : el('div', { class: 'stack', style: 'margin-top:10px' }, list.length ? list.map(v => meetingCard(v)) : el('div', { class: 'card empty', text: 'Nothing logged yet — tap “+ Log meeting”.' })))
}
const SECOND = '2nd meeting'
const hasHeld = id => S.convos.some(v => v.contact_id === id && convKind(v.notes) === 'mheld')
function openMeetingForm({ contactId, second } = {}) {
  const T = today()
  const who = contactSelect(contactId || '')
  who.firstChild.textContent = '— Pick who you met with —'
  const kind = el('select', null, el('option', { value: 'held', text: 'Meeting held (I met with them)' }), el('option', { value: 'set', text: 'Meeting set (booked for later)' }))
  const date = el('input', { type: 'date', value: ymd(T) })
  const time = el('input', { type: 'time' })
  const where = el('input', { placeholder: 'At the property, their office, Zoom…' })
  const aboutWrap = el('label', { class: 'f' }, 'Meeting is about')
  let about = propertyPicker(contactId || '')
  aboutWrap.append(about)
  const syncAbout = () => { const n = propertyPicker(who.value); about.replaceWith(n); about = n; aboutWrap.classList.toggle('hidden', !propsFor(who.value).length) }
  who.addEventListener('change', syncAbout)
  if (!propsFor(contactId || '').length) aboutWrap.classList.add('hidden')
  const notes = el('textarea', { rows: 7, placeholder: 'What you learned — goals, timing, debt, tenants, other buildings, buy box, rapport notes…' })
  const nextDate = el('input', { type: 'date', value: ymd(addBusinessDays(T, 2)) })
  const nextTime = el('input', { type: 'time' })
  const nextStep = el('input', { placeholder: 'e.g. Deliver strategic analysis of the building' })
  const pri = el('select', null, el('option', { value: '', text: 'Keep current' }), PRIS.map(p => el('option', { value: p, text: p })))
  const dateLbl = el('span', { text: 'Date you met' })
  const nextBox = el('div', { class: 'stack' },
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Follow-up date', nextDate), el('label', { class: 'f' }, 'Time (optional)', nextTime)),
    el('label', { class: 'f' }, 'Next step', nextStep))
  kind.onchange = () => {
    const isSet = kind.value === 'set'
    dateLbl.textContent = isSet ? 'Meeting date' : 'Date you met'
    if (isSet && date.value === ymd(T)) date.value = ymd(addBusinessDays(T, 2))
    nextBox.classList.toggle('hidden', isSet)
  }
  const err = el('div', { class: 'err' })
  // 2nd meeting: ticked automatically when you've already met this person; you can always tick/untick it
  const secondBox = el('input', { type: 'checkbox', checked: !!second || (contactId ? hasHeld(contactId) : false) })
  who.addEventListener('change', () => { if (!second) secondBox.checked = hasHeld(who.value) })
  const save = el('button', { class: 'btn primary', type: 'submit' }, 'Save meeting')
  const form = el('form', { class: 'stack', onsubmit: async e => {
    e.preventDefault()
    const c = contactById(who.value)
    if (!c) { err.textContent = 'Pick who you met with.'; return }
    const isSet = kind.value === 'set'
    if (!isSet && !notes.value.trim()) { err.textContent = 'Add your notes from the meeting.'; return }
    save.disabled = true; err.textContent = ''
    const t = time.value ? ' at ' + fmtTime(time.value) : ''
    const place = where.value.trim() ? ' — ' + where.value.trim() : ''
    const body = notes.value.trim() ? ' — ' + notes.value.trim() : ''
    try {
      if (isSet) {
        const when = `${fmt(date.value, { weekday: 'short', month: 'short', day: 'numeric' })}${t}${place}`
        await logCall(c, { note: 'Meeting set for ' + when + body, talked: ymd(T), priority: pri.value || c.priority || 'C', next: date.value, nextTime: time.value || null, nextNote: (secondBox.checked ? 'MEETING (2nd) ' : 'MEETING ') + when, meeting: true, propertyId: about.value || null, tags: secondBox.checked ? [SECOND] : undefined })
      } else {
        await logCall(c, { note: 'Meeting held' + place + body, talked: date.value, priority: pri.value || c.priority || 'C', next: nextDate.value || null, nextTime: nextTime.value || null, nextNote: nextStep.value.trim() || 'Follow up from meeting ' + fmt(date.value), meeting: true, propertyId: about.value || null, tags: secondBox.checked ? [SECOND] : undefined })
      }
      toast((secondBox.checked ? '2nd meeting ' : 'Meeting ') + (isSet ? 'set' : 'logged')); _RM = null; closeDrawer(); render({ soft: true })
    } catch (x) { err.textContent = 'Couldn’t save: ' + (x.message || x); save.disabled = false }
  } },
    el('h2', { text: second ? 'Log a 2nd meeting' : 'Log a meeting' }),
    el('label', { class: 'f' }, 'Who', who),
    el('label', { class: 'f' }, 'Type', kind),
    el('label', { class: 'cap-pf', style: 'padding:0' }, secondBox, el('span', { text: 'This is a 2nd meeting (counts in your 2nd meetings KPI)' })),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, dateLbl, date), el('label', { class: 'f' }, 'Time (optional)', time)),
    el('label', { class: 'f' }, 'Where', where),
    aboutWrap,
    el('label', { class: 'f' }, 'Meeting notes', notes),
    el('label', { class: 'f' }, 'Priority', pri),
    nextBox, err, el('div', { class: 'actions' }, save))
  DRAWER.kind = 'meetform'; DRAWER.id = null
  showDrawer(form)
}


/* ---------- Notes (general notes when you didn't talk — never counted as a call) ---------- */
const isNote = n => /^note:/i.test(String(n || '').trim())
const noteBody = n => String(n || '').trim().replace(/^note:\s*/i, '')
// A note + optional new follow-up. Doesn't touch "last talked" or priority, and doesn't count toward call KPIs.
function noteForm(c, { hidden, onDone } = {}) {
  const who = c ? null : contactSelect('')
  if (who) who.firstChild.textContent = '— Pick a contact —'
  const date = el('input', { type: 'date', value: ymd(today()), oninput: markDirty })
  const text = el('textarea', { rows: 4, placeholder: 'Anything worth remembering — drove by the building, saw a listing, sent a mailer, heard he’s traveling…', oninput: markDirty })
  const cur = () => c || contactById(who?.value)
  const fDate = el('input', { type: 'date', value: c?.next_follow_up || '', oninput: markDirty })
  const fTime = el('input', { type: 'time', value: c?.next_time ? String(c.next_time).slice(0, 5) : '', oninput: markDirty })
  const fStep = el('input', { placeholder: 'What to do that day', value: c?.next_note || '', oninput: markDirty })
  if (who) who.onchange = () => { const x = cur(); fDate.value = x?.next_follow_up || ''; fTime.value = x?.next_time ? String(x.next_time).slice(0, 5) : ''; fStep.value = x?.next_note || '' }
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary', type: 'button' }, 'Save note')
  save.onclick = async () => {
    const x = cur()
    if (!x) { err.textContent = 'Pick a contact.'; return }
    if (!text.value.trim()) { err.textContent = 'Write the note.'; return }
    save.disabled = true; err.textContent = ''
    try {
      const { error } = await sb.from('conversations').insert({ contact_id: x.id, talked_on: date.value || ymd(today()), notes: 'Note: ' + text.value.trim() })
      if (error) throw error
      const patch = {}
      if ((fDate.value || null) !== (x.next_follow_up || null)) patch.next_follow_up = fDate.value || null
      if ((fTime.value || null) !== (x.next_time ? String(x.next_time).slice(0, 5) : null)) patch.next_time = fTime.value || null
      if (fStep.value.trim() !== (x.next_note || '')) patch.next_note = fStep.value.trim() || null
      if (Object.keys(patch).length) { patch.updated_at = nowIso(); const { error: e2 } = await sb.from('contacts').update(patch).eq('id', x.id); if (e2) throw e2 }
      await Promise.all([loadTable('conversations'), Object.keys(patch).length ? loadTable('contacts') : null])
      toast('Note saved' + (patch.next_follow_up ? ` · follow-up ${fmt(patch.next_follow_up, { weekday: 'short', month: 'short', day: 'numeric' })}` : ''))
      if (onDone) onDone(); else { render({ soft: true }); refreshDrawer(true) }
    } catch (x2) { err.textContent = 'Couldn’t save: ' + (x2.message || x2); save.disabled = false }
  }
  return el('div', { class: 'stack' + (hidden ? ' hidden' : '') },
    who ? el('label', { class: 'f' }, 'Contact', who) : null,
    el('label', { class: 'f' }, 'Date', date),
    el('label', { class: 'f' }, 'Note', text),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Follow-up date (change to move it)', fDate), el('label', { class: 'f' }, 'Time (blank = first call block)', fTime)),
    el('label', { class: 'f' }, 'Next step', fStep),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin:0', text: 'Notes don’t count as a call and don’t change “last talked.”' }),
    err, el('div', { class: 'actions' }, save))
}
function openNoteForm() {
  DRAWER.kind = 'noteform'; DRAWER.id = null
  showDrawer(el('div', { class: 'stack' }, el('h2', { text: 'Add a note' }), noteForm(null, { onDone: () => { closeDrawer(); render({ soft: true }) } })))
}
function notesView() {
  const q = (S.noteQ || '').toLowerCase()
  const all = S.convos.filter(v => isNote(v.notes)).sort((a, b) => String(b.talked_on).localeCompare(String(a.talked_on)) || b.id - a.id)
  const rows = all.filter(v => { if (!q) return true; const c = contactById(v.contact_id); return (noteBody(v.notes) + ' ' + (c?.name || '') + ' ' + (c?.address || '')).toLowerCase().includes(q) })
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'Notes' }), el('p', { class: 'muted', text: `${all.length} note${all.length === 1 ? '' : 's'} · general notes when you didn’t talk to them` })),
      el('div', { class: 'actions' }, el('button', { class: 'btn primary', onclick: openNoteForm }, '+ Add note'))),
    el('input', { class: 'search', placeholder: 'Search notes or names…', value: S.noteQ || '', 'data-keep': 'noteq', oninput: e => { S.noteQ = e.target.value; render({ soft: true }) } }),
    el('div', { class: 'card', style: 'margin-top:10px' }, rows.length ? el('ul', { class: 'list' }, rows.map(v => {
      const c = contactById(v.contact_id)
      return el('li', { class: 'item', onclick: () => c && openContact(c.id) },
        el('span', { class: 'pri ' + (c?.priority || 'C'), text: c?.priority || 'C' }),
        el('div', { class: 'who' },
          el('div', { class: 'name', text: c?.name || v.contact_id }),
          el('div', { class: 'sub', style: 'white-space:normal', text: noteBody(v.notes) })),
        el('div', { class: 'when' }, fmt(v.talked_on, { month: 'short', day: 'numeric' }),
          c?.next_follow_up ? el('div', { class: 'muted', style: 'font-size:12px', text: 'Next ' + fmt(c.next_follow_up, { month: 'short', day: 'numeric' }) }) : null))
    })) : el('div', { class: 'empty', text: q ? 'No notes match.' : 'No notes yet — tap “+ Add note”, or use “Add a note” on any contact card.' })))
}


/* Follow-up on a prospect card — for a good conversation where you want to call back on a set day (stays a prospect) */
function prospectFollowUp(r) {
  const has = !!(r.callback_note || r.callback_time)
  const date = el('input', { type: 'date', value: has ? r.next_attempt_on : ymd(addBusinessDays(today(), 2)) })
  const time = el('input', { type: 'time', value: r.callback_time ? String(r.callback_time).slice(0, 5) : '' })
  const what = el('input', { placeholder: 'What to do — e.g. call back after he talks to his partner', value: r.callback_note || '' })
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary small', type: 'button' }, has ? 'Update follow-up' : 'Set follow-up')
  save.onclick = async () => {
    if (!date.value) { err.textContent = 'Pick a date.'; return }
    save.disabled = true; err.textContent = ''
    const patch = { next_attempt_on: date.value, callback_time: time.value || null, callback_note: what.value.trim() || 'Follow up', updated_at: nowIso() }
    if (['New', 'Bad data'].includes(r.status)) patch.status = 'Attempted'
    const { error } = await sb.from('prospects').update(patch).eq('id', r.id)
    if (error) { err.textContent = error.message; save.disabled = false; return }
    await openProspect(r.id); refreshProspects()
    toast(`Follow-up set for ${fmt(date.value, { weekday: 'short', month: 'short', day: 'numeric' })}${time.value ? ' at ' + fmtTime(time.value) : ''}`)
  }
  const clear = has ? el('button', { class: 'btn small ghost', type: 'button', onclick: async e => {
    e.currentTarget.disabled = true
    const { error } = await sb.from('prospects').update({ callback_time: null, callback_note: null, updated_at: nowIso() }).eq('id', r.id)
    if (error) { toast(error.message); return }
    toast('Follow-up cleared'); refreshProspects(); openProspect(r.id)
  } }, 'Clear') : null
  return el('div', { class: 'box stack', style: 'margin-top:14px' },
    el('h4', { style: 'margin:0', text: has ? '📅 Follow-up' : '📅 Good conversation? Set a follow-up' }),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Date', date), el('label', { class: 'f' }, 'Time (optional)', time)),
    el('label', { class: 'f' }, 'Next step', what),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin:0', text: 'They stay on your prospect list and jump to the top of “To call” that day. Use “Talked ✓” instead to make them a contact.' }),
    err, el('div', { class: 'actions' }, save, clear))
}


/* Delete a prospect (and its numbers). Past dials stay in the call log so KPIs don't change. */
async function deleteProspect(r, btn) {
  const n = (r.prospect_phones || []).length
  if (!confirm(`Delete ${r.owner_name} from your prospect list?\n\nThis removes them and their ${n} number${n === 1 ? '' : 's'} from every building they're on. Calls you already made still count in your KPIs. This can't be undone.`)) return
  btn.disabled = true
  const left = BCTX.b ? bPeople(BCTX.b).filter(x => x.id !== r.id && x.status !== 'Removed') : []
  const { error } = await sb.from('prospects').delete().eq('id', r.id)
  if (error) { toast('Couldn’t delete: ' + error.message); btn.disabled = false; return }
  if (left.length) { toast(`${r.owner_name} deleted`); refreshProspects(); openBuilding(BCTX.id, { back: true }) }
  else goNextProspect(null, `${r.owner_name} deleted`)
}


/* Co-owners: other owners/managers on this contact's buildings (from the prospect list), shown apart from the contact */
const COOWN = {}
/* ---------- Phone numbers on a contact card, each tagged with whose it is ---------- */
const PHONE_ROLES = ['Owner', 'Co-owner', 'Partner', 'Spouse', 'LLC manager / officer', 'Office / assistant', 'Property manager', 'Tenant', 'Former owner', 'Other']
const PHONE_STATUSES = ['Good', 'Untested', 'No answer', 'Voicemail', 'Wrong number', 'Disconnected', 'Do not call']
async function reloadPhones() { await Promise.all([loadTable('contact_phones'), loadTable('contacts')]); render({ soft: true }); refreshDrawer(true) }

function phonesSection(c) {
  const list = phonesFor(c.id), calling = callingFor(c)
  const formSlot = el('div')
  const openForm = ph => { formSlot.replaceChildren(phoneForm(c, ph, () => formSlot.replaceChildren())); formSlot.querySelector('input')?.focus() }
  const pick = ph => { S.calling[c.id] = ph.id }
  const row = ph => {
    const dead = PHONE_DEAD.includes(ph.status), on = calling && calling.id === ph.id, other = isOtherPerson(c, ph)
    const status = el('select', { class: 'mini', title: 'Number status', onchange: async e => {
      const { error } = await sb.from('contact_phones').update({ status: e.target.value }).eq('id', ph.id)
      if (error) toast(error.message); else { toast(`${ph.phone} marked ${e.target.value}`); reloadPhones() }
    } }, PHONE_STATUSES.map(s => el('option', { value: s, text: s, selected: s === ph.status })))
    return el('div', { class: 'cphone' + (dead ? ' dead' : '') + (on ? ' on' : '') },
      el('div', { class: 'ph-head' },
        el('a', { class: 'tel', href: telHref(ph.phone), onclick: e => { pick(ph); callListen(c)(e) }, text: ph.phone }),
        el('b', { text: ph.person_name || 'Unknown' }),
        ph.role ? el('span', { class: other ? 'cotag' : 'ptag', text: ph.role }) : null,
        ph.is_primary ? el('span', { class: 'ptag good', text: '★ Main' }) : null,
        dead ? el('span', { class: 'ptag ' + slug(ph.status), text: ph.status }) : null,
        on && list.length > 1 ? el('span', { class: 'calling-tag', text: 'Calling' }) : null),
      ph.notes ? el('div', { class: 'muted', style: 'font-size:12.5px;margin-top:3px', text: ph.notes }) : null,
      el('div', { class: 'actions', style: 'margin-top:6px;gap:6px' },
        !on && !dead ? el('button', { class: 'btn small', title: 'Calls you log from the buttons below get tagged with this person', onclick: () => { pick(ph); refreshDrawer(true) } }, 'I’m calling ' + (ph.person_name ? ph.person_name.split(' ')[0] : 'this number')) : null,
        smsHref(ph.phone) && !dead ? el('a', { class: 'btn small ghost', href: smsHref(ph.phone) }, 'Text') : null,
        status,
        el('button', { class: 'btn small ghost', onclick: () => openForm(ph) }, 'Edit'),
        !ph.is_primary && !dead ? el('button', { class: 'btn small ghost', title: other ? `Make ${ph.person_name} the main person on this card (name, main number, calendar events)` : 'Use this as the card’s main number (calendar events, call lists)', onclick: async () => {
          // A co-owner's number → they become the main person on the card; the old main person stays on as a co-owner
          const was = { name: c.name, phone: c.phone || null }
          const patch = { phone: ph.phone, updated_at: nowIso() }
          if (other && ph.person_name) patch.name = ph.person_name
          const { error } = await sb.from('contacts').update(patch).eq('id', c.id)
          if (error) { toast(error.message); return }
          if (patch.name) {
            // Keep the previous main person's numbers labelled with their name
            for (const x of phonesFor(c.id)) if (!x.person_name && x.id !== ph.id) await sb.from('contact_phones').update({ person_name: was.name, role: x.role || 'Co-owner' }).eq('id', x.id)
            await sb.from('contact_phones').update({ role: 'Owner' }).eq('id', ph.id)
            await sb.from('conversations').insert({ contact_id: c.id, talked_on: ymd(today()), notes: `Note: main contact changed from ${was.name} to ${ph.person_name}` })
            loadTable('conversations')
          }
          pushUndo(patch.name ? `making ${ph.person_name} the main contact` : 'main number change', async () => { okq(await sb.from('contacts').update({ ...was, updated_at: nowIso() }).eq('id', c.id)); await loadTable('contacts') })
          toast(patch.name ? `${ph.person_name} is now the main person on this card` : `${ph.phone} is now the main number`); reloadPhones()
        } }, other && ph.person_name ? `Make ${ph.person_name.split(' ')[0]} main` : 'Make main') : null,
        el('button', { class: 'btn small ghost danger-text', onclick: e => removePhone(c, ph, e.currentTarget) }, 'Remove')))
  }
  return el('div', { class: 'cphones' },
    el('div', { class: 'section-title', style: 'margin-top:14px', text: `Phone numbers (${list.length})` }),
    list.length > 1 ? el('p', { class: 'muted', style: 'font-size:12.5px;margin:0 0 6px', text: 'Tap a number to call it — the outcome you log below is saved under whoever’s number it is.' }) : null,
    list.length ? list.map(row) : el('p', { class: 'muted', text: 'No numbers yet.' }),
    formSlot,
    el('button', { class: 'btn small', onclick: () => openForm(null) }, '+ Add a number'))
}

function phoneForm(c, ph, close) {
  const names = [...new Set([c.name, ...phonesFor(c.id).map(p => p.person_name),
    ...((COOWN[c.id]?.rows || []).flatMap(b => (b.prospect_building_people || []).map(x => x.prospects?.owner_name)))].filter(Boolean))]
  const dl = 'names-' + slug(c.id)
  const phone = el('input', { type: 'tel', value: ph?.phone || '', placeholder: '(941) 555-0123' })
  const person = el('input', { value: ph?.person_name || '', placeholder: 'Whose number is it?', list: dl })
  const roles = ph?.role && !PHONE_ROLES.includes(ph.role) ? [ph.role, ...PHONE_ROLES] : PHONE_ROLES
  const role = el('select', null, roles.map(r => el('option', { value: r, text: r, selected: ph ? ph.role === r : r === 'Co-owner' })))
  const note = el('input', { value: ph?.notes || '', placeholder: 'Optional — e.g. cell, office line, best after 5' })
  person.addEventListener('change', () => { if (!ph && person.value.trim().toLowerCase() === c.name.toLowerCase()) role.value = 'Owner' })
  const err = el('div', { class: 'err' })
  const save = el('button', { class: 'btn primary small' }, ph ? 'Save number' : 'Add number')
  save.onclick = async () => {
    const digits = phone.value.replace(/\D/g, '')
    if (digits.length < 7) { err.textContent = 'Enter the phone number.'; return }
    if (!person.value.trim()) { err.textContent = 'Say whose number it is.'; return }
    save.disabled = true; err.textContent = ''
    const row = { phone: fmtPhone(phone.value), person_name: person.value.trim(), role: role.value, notes: note.value.trim() || null }
    const { error } = ph ? await sb.from('contact_phones').update(row).eq('id', ph.id)
      : await sb.from('contact_phones').insert({ ...row, contact_id: c.id, status: 'Untested' })
    if (error) { err.textContent = /duplicate|unique/i.test(error.message) ? 'That number is already on this card.' : 'Couldn’t save: ' + error.message; save.disabled = false; return }
    // Editing the main number keeps the card's main phone in step
    if (ph?.is_primary && row.phone !== ph.phone) await sb.from('contacts').update({ phone: row.phone, updated_at: nowIso() }).eq('id', c.id)
    toast(ph ? 'Number updated' : `Added ${row.phone} for ${row.person_name}`); close(); reloadPhones()
  }
  return el('div', { class: 'box stack', style: 'margin:8px 0' },
    el('datalist', { id: dl }, names.map(n => el('option', { value: n }))),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Phone', phone), el('label', { class: 'f' }, 'Whose number', person)),
    el('div', { class: 'row2' }, el('label', { class: 'f' }, 'Their role', role), el('label', { class: 'f' }, 'Note', note)),
    err, el('div', { class: 'actions' }, save, el('button', { class: 'btn small ghost', onclick: close }, 'Cancel')))
}

async function removePhone(c, ph, btn) {
  if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = 'Tap again to remove'; setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Remove' }, 3000); return }
  btn.disabled = true
  if (ph.is_primary) {
    // Hand the main-number job to the next working number (or clear it)
    const next = phonesFor(c.id).find(p => p.id !== ph.id && !PHONE_DEAD.includes(p.status))
    await sb.from('contacts').update({ phone: next?.phone || null, updated_at: nowIso() }).eq('id', c.id)
  }
  const { error } = await sb.from('contact_phones').delete().eq('id', ph.id)
  if (error) { toast(error.message); btn.disabled = false; return }
  if (S.calling[c.id] === ph.id) delete S.calling[c.id]
  toast(`Removed ${ph.phone}`); reloadPhones()
}

async function addCoOwnerPhone(c, r, p, role) {
  const { error } = await sb.from('contact_phones').insert({ contact_id: c.id, phone: p.phone, person_name: r.owner_name, role: r.title || role || 'Co-owner',
    status: PHONE_STATUSES.includes(p.status) ? p.status : 'Untested', notes: r.company || null })
  if (error) toast(/duplicate|unique/i.test(error.message) ? 'Already on the card' : error.message)
  else { toast(`Added ${r.owner_name}’s ${p.phone} to the card`); reloadPhones() }
}

function coOwnersSection(c) {
  const props = propsFor(c.id)
  if (!props.length) return null
  const key = c.id + '|' + props.map(p => p.id).join(',')
  const cache = COOWN[c.id]
  if (!cache || cache.key !== key) {
    COOWN[c.id] = { key, rows: null }
    const keys = [...new Set(props.map(p => bkeyOf(p.address, p.city)))]
    sb.from('prospect_buildings').select('id, address, city, property_name, prospect_building_people(role, verified, prospects(id, owner_name, title, company, status, converted_contact_id, prospect_phones(phone, status)))').in('bkey', keys)
      .then(({ data }) => { if (COOWN[c.id]?.key !== key) return; COOWN[c.id].rows = data || []; if (DRAWER.kind === 'contact' && DRAWER.id === c.id) refreshDrawer() })
    return null
  }
  if (!cache.rows) return null
  const items = []
  for (const b of cache.rows) for (const x of b.prospect_building_people || []) {
    const r = x.prospects
    if (!r || r.converted_contact_id === c.id || r.status === 'Removed') continue
    items.push({ b, r, role: x.role, verified: x.verified })
  }
  if (!items.length) return null
  return el('div', { class: 'coowners' },
    el('div', { class: 'section-title', style: 'margin-top:0', text: `Co-owners & managers (${items.length})` }),
    el('p', { class: 'muted', style: 'font-size:12.5px;margin:0 0 4px', text: `Other people on ${c.name.split(' ')[0]}’s buildings — not ${c.name.split(' ')[0]}.` }),
    items.map(({ b, r, role, verified }) => {
      const live = (r.prospect_phones || []).filter(p => !PHONE_BAD.includes(p.status))
      return el('div', { class: 'coowner' },
        el('div', { class: 'ph-head' }, el('span', { class: 'cotag', text: 'Co-owner' }), el('b', { text: r.owner_name }), r.title || role ? el('span', { class: 'muted', text: r.title || role }) : null, verifyTag(verified),
          r.status === 'Converted' ? el('span', { class: 'ptag converted', text: 'Contact' }) : el('span', { class: 'ptag ' + slug(r.status), text: r.status })),
        el('div', { class: 'muted', style: 'font-size:12.5px', text: '🏢 ' + [bTitle(b), b.city].filter(Boolean).join(', ') + (r.company ? ' · ' + r.company : '') }),
        live.length ? el('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin-top:4px' }, live.map(p => {
          const onCard = phonesFor(c.id).some(x => x.digits === digitsOf(p.phone))
          return el('span', { style: 'display:inline-flex;gap:4px;align-items:center' }, el('a', { class: 'tel', href: telHref(p.phone), text: p.phone }),
            onCard ? el('span', { class: 'muted', style: 'font-size:12px', text: '✓ on card' })
              : el('button', { class: 'btn small ghost', title: `Put this number on ${c.name.split(' ')[0]}’s card, labeled as ${r.owner_name}’s`, onclick: e => { e.currentTarget.disabled = true; addCoOwnerPhone(c, r, p, role) } }, '+ Add to card'))
        })) : el('div', { class: 'muted', style: 'font-size:12.5px', text: 'No working numbers' }),
        el('div', { class: 'actions', style: 'margin-top:6px' },
          r.status === 'Converted' && r.converted_contact_id ? el('button', { class: 'btn small', onclick: () => openContact(r.converted_contact_id) }, 'Open their contact card') : el('button', { class: 'btn small', onclick: () => { go('prospects'); openBuilding(b.id) } }, 'Call from the building card')))
    }))
}

/* ---------- Holiday notes (who gets a holiday card / handwritten note this year) ---------- */
const holYear = () => S.holYear || today().getFullYear()
const holidayFor = (cid, y = holYear()) => S.holiday.find(h => h.contact_id === cid && h.year === y)
async function addToHoliday(ids, y = holYear()) {
  const rows = ids.filter(id => !holidayFor(id, y)).map(id => ({ contact_id: id, year: y }))
  if (!rows.length) return 0
  const { error } = await sb.from('holiday_notes').insert(rows)
  if (error) throw error
  await loadTable('holiday_notes')
  return rows.length
}
async function setHolidaySent(h, sent) {
  const day = ymd(today())
  const { error } = await sb.from('holiday_notes').update({ sent_on: sent ? day : null }).eq('id', h.id)
  if (error) { toast(error.message); return }
  // Keep it in their history as a note (doesn't count as a call or conversation)
  if (sent) await sb.from('conversations').insert({ contact_id: h.contact_id, talked_on: day, notes: 'Note: Holiday note sent' + (h.note ? ' — ' + h.note : '') })
  await Promise.all([loadTable('holiday_notes'), sent ? loadTable('conversations') : null])
  render({ soft: true }); if (DRAWER.kind) refreshDrawer(true)
}
function holidayButton(c) {
  const h = holidayFor(c.id)
  return el('div', { style: 'margin-top:8px' }, h
    ? el('button', { class: 'btn small', onclick: () => { go('holiday') ; closeDrawer() } }, h.sent_on ? `Holiday note sent ${fmt(h.sent_on, { month: 'short', day: 'numeric' })}` : `On ${holYear()} holiday list ›`)
    : el('button', { class: 'btn small', onclick: async e => { e.currentTarget.disabled = true; try { await addToHoliday([c.id]); toast(`${c.name} added to holiday notes`); render({ soft: true }); refreshDrawer(true) } catch (x) { toast(x.message) } } }, 'Add to holiday notes'))
}
function holidayRow(h) {
  const c = contactById(h.contact_id); if (!c) return null
  const save = async (patch) => { const { error } = await sb.from('holiday_notes').update(patch).eq('id', h.id); if (error) toast(error.message); else { Object.assign(h, patch) } }
  const note = el('input', { placeholder: 'What to write — e.g. thanks for the meeting, hope the trial cases went well', value: h.note || '', onchange: e => save({ note: e.target.value.trim() || null }) })
  const mail = el('input', { placeholder: 'Mail to (address)', value: h.mail_to || c.address || '', onchange: e => save({ mail_to: e.target.value.trim() || null }) })
  return el('div', { class: 'card', style: 'padding:12px 14px' + (h.sent_on ? ';opacity:.65' : '') },
    el('div', { style: 'display:flex;align-items:center;gap:10px' },
      el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }),
      el('div', { style: 'flex:1;min-width:0;cursor:pointer', onclick: () => openContact(c.id) },
        el('b', { text: c.name }), c.contact_type ? el('span', { class: 'tag ' + c.contact_type, text: c.contact_type, style: 'margin-left:6px' }) : null,
        el('div', { class: 'muted', style: 'font-size:13px', text: [c.company, c.address].filter(Boolean).join(' · ') })),
      h.sent_on
        ? el('button', { class: 'btn small', title: 'Undo', onclick: () => setHolidaySent(h, false) }, `✓ Sent ${fmt(h.sent_on, { month: 'short', day: 'numeric' })}`)
        : el('button', { class: 'btn small primary', onclick: () => setHolidaySent(h, true) }, 'Mark sent'),
      el('button', { class: 'btn small ghost', title: 'Remove from list', onclick: async () => { const { error } = await sb.from('holiday_notes').delete().eq('id', h.id); if (error) return toast(error.message); await loadTable('holiday_notes'); render({ soft: true }) } }, '✕')),
    el('div', { class: 'row2', style: 'margin-top:8px' }, note, mail))
}
function holidayView() {
  const y = holYear()
  const list = S.holiday.filter(h => h.year === y && contactById(h.contact_id))
    .sort((a, b) => (!!a.sent_on - !!b.sent_on) || (contactById(a.contact_id).priority || 'C').localeCompare(contactById(b.contact_id).priority || 'C') || contactById(a.contact_id).name.localeCompare(contactById(b.contact_id).name))
  const sent = list.filter(h => h.sent_on).length
  const years = [...new Set([today().getFullYear(), ...S.holiday.map(h => h.year)])].sort((a, b) => b - a)
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'Holiday notes' }), el('p', { class: 'muted', text: `${y} · ${list.length} on the list · ${sent} sent · ${list.length - sent} to go` })),
      el('div', { class: 'actions' },
        years.length > 1 ? el('select', { onchange: e => { S.holYear = Number(e.target.value); render({ soft: true }) } }, years.map(v => el('option', { value: v, text: v, selected: v === y }))) : null,
        el('button', { class: 'btn primary', onclick: openHolidayPicker }, '+ Add people'))),
    el('div', { class: 'stack', style: 'margin-top:10px' }, list.length ? list.map(holidayRow) : el('div', { class: 'card empty', text: 'Nobody on the list yet — tap “+ Add people”, or use “Add to holiday notes” on any contact card.' })))
}
function openHolidayPicker() {
  const y = holYear(), picked = new Set()
  let q = '', pri = ''
  const listBox = el('div', { class: 'card', style: 'max-height:55vh;overflow:auto' })
  const count = el('span', { text: '' })
  const paint = () => {
    const rows = [...S.contacts].filter(c => !holidayFor(c.id, y))
      .filter(c => (!pri || (c.priority || 'C') === pri) && (!q || (c.name + ' ' + (c.company || '') + ' ' + (c.address || '')).toLowerCase().includes(q)))
      .sort((a, b) => (a.priority || 'C').localeCompare(b.priority || 'C') || a.name.localeCompare(b.name))
    listBox.replaceChildren(rows.length ? el('ul', { class: 'list' }, rows.map(c => {
      const box = el('input', { type: 'checkbox', checked: picked.has(c.id), onclick: e => e.stopPropagation(), onchange: e => { e.target.checked ? picked.add(c.id) : picked.delete(c.id); count.textContent = picked.size ? `Add ${picked.size}` : 'Add' } })
      return el('li', { class: 'item', onclick: () => { box.checked = !box.checked; box.onchange({ target: box }) } }, box,
        el('span', { class: 'pri ' + (c.priority || 'C'), text: priTxt(c.priority || 'C'), title: priName(c.priority || 'C') }),
        el('div', { class: 'who' }, el('div', { class: 'name', text: c.name }), el('div', { class: 'sub', text: [c.company, c.address].filter(Boolean).join(' · ') })))
    })) : el('div', { class: 'empty', text: 'Everyone matching is already on the list.' }))
  }
  const chips = el('div', { class: 'filters' }, ['', 'A', 'B', 'C'].map(p => el('button', { class: 'chip' + (p === pri ? ' on' : ''), onclick: e => { pri = p; chips.querySelectorAll('.chip').forEach(n => n.classList.remove('on')); e.currentTarget.classList.add('on'); paint() } }, p || 'All')))
  const allBtn = el('button', { class: 'btn small', onclick: () => { listBox.querySelectorAll('input[type=checkbox]').forEach(b => { if (!b.checked) { b.checked = true; b.onchange({ target: b }) } }) } }, 'Select all shown')
  const add = el('button', { class: 'btn primary', onclick: async () => {
    if (!picked.size) return toast('Pick at least one person')
    add.disabled = true
    try { const n = await addToHoliday([...picked], y); toast(`${n} added to ${y} holiday notes`); closeDrawer(); render({ soft: true }) } catch (x) { toast(x.message); add.disabled = false }
  } }, count)
  count.textContent = 'Add'
  DRAWER.kind = null; DRAWER.id = null
  showDrawer(el('div', { class: 'stack' },
    el('h2', { text: `Add to ${y} holiday notes` }),
    el('input', { class: 'search', placeholder: 'Search contacts…', oninput: e => { q = e.target.value.toLowerCase(); paint() } }),
    el('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, chips, allBtn),
    listBox,
    el('div', { class: 'actions' }, add)))
  paint()
}

/* ---------- Cap Rates: market analysis by county, submarket, type, size ---------- */
// Comps live in cap_comps (public listings/sales now, CoStar exports later). Pro forma caps are left out of the stats unless switched on.
const CAP = { rows: null, bench: [], loading: false, county: 'all', type: 'all', size: 'all', status: 'all', src: 'all', pf: false, group: 'county', sort: 'cap', dir: 1 }
const CAP_COUNTIES = ['Sarasota', 'Manatee', 'Pinellas', 'Hillsborough', 'Lee', 'Charlotte']
const CAP_SIZES = [['lt5', 'Under 5K SF', 0, 5000], ['5to10', '5–10K SF', 5000, 10000], ['10to25', '10–25K SF', 10000, 25000], ['25p', '25K+ SF', 25000, Infinity]]
const capSize = sf => sf == null ? null : (CAP_SIZES.find(([, , lo, hi]) => sf >= lo && sf < hi) || [])[0]
const capSizeLabel = k => (CAP_SIZES.find(s => s[0] === k) || [, 'Size unknown'])[1]
const capPct = v => v == null ? '—' : Number(v).toFixed(2).replace(/0$/, '') + '%'
const median = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
async function loadCap(force) {
  if (CAP.loading || (CAP.rows && !force)) return
  CAP.loading = true
  const [c, b] = await Promise.all([
    sb.from('cap_comps').select('*').order('county').order('submarket'),
    sb.from('cap_benchmarks').select('*').order('market').order('period_end', { ascending: false })])
  CAP.loading = false
  if (c.error) { toast(c.error.message); CAP.rows = []; } else CAP.rows = c.data
  CAP.bench = b.data || []
  if (S.tab === 'caps') render({ soft: true })
}
function capFiltered() {
  return (CAP.rows || []).filter(r =>
    (CAP.county === 'all' || r.county === CAP.county) &&
    (CAP.type === 'all' || r.property_type === CAP.type) &&
    (CAP.size === 'all' || capSize(r.building_sf == null ? null : +r.building_sf) === CAP.size) &&
    (CAP.status === 'all' || r.status === CAP.status) &&
    (CAP.src === 'all' || r.data_source === CAP.src))
}
const capCounted = rows => rows.filter(r => r.cap_rate != null && (CAP.pf || r.cap_basis !== 'Pro forma'))
function capStats(rows) {
  const caps = capCounted(rows).map(r => +r.cap_rate), psf = rows.map(r => r.price_psf).filter(v => v != null).map(Number)
  return { n: caps.length, med: median(caps), avg: caps.length ? caps.reduce((a, b) => a + b, 0) / caps.length : null, min: caps.length ? Math.min(...caps) : null, max: caps.length ? Math.max(...caps) : null, psf: median(psf), caps }
}
function capView() {
  loadCap()
  if (!CAP.rows) return el('div', { class: 'card empty', text: 'Loading cap rates…' })
  const rows = capFiltered(), st = capStats(rows)
  const sel = (key, opts, label) => el('label', { class: 'cap-f' }, el('span', { text: label }),
    el('select', { onchange: e => { CAP[key] = e.target.value; render({ soft: true }) } }, opts.map(([v, t]) => el('option', { value: v, text: t, selected: CAP[key] === v }))))
  const counties = [...new Set([...CAP_COUNTIES, ...CAP.rows.map(r => r.county)])]
  const filters = el('div', { class: 'cap-filters' },
    sel('county', [['all', 'All counties'], ...counties.map(c => [c, c])], 'County'),
    sel('type', [['all', 'Office + medical'], ['Office', 'Office'], ['Medical office', 'Medical office']], 'Type'),
    sel('size', [['all', 'Any size'], ...CAP_SIZES.map(([k, t]) => [k, t])], 'Size'),
    sel('status', [['all', 'Asking + sold'], ['Asking', 'Asking (listings)'], ['Sold', 'Sold (closed)']], 'Status'),
    sel('src', [['all', 'Public + CoStar'], ['Public', 'Public'], ['CoStar', 'CoStar']], 'Data'),
    el('label', { class: 'cap-pf' }, el('input', { type: 'checkbox', checked: CAP.pf, onchange: e => { CAP.pf = e.target.checked; render({ soft: true }) } }), el('span', { text: 'Count pro forma caps' })))
  const tiles = el('div', { class: 'stats' },
    el('div', { class: 'stat card' }, el('b', { text: capPct(st.med) }), el('span', { text: 'Median cap' })),
    el('div', { class: 'stat card' }, el('b', { text: st.n ? `${capPct(st.min)} – ${capPct(st.max)}` : '—', style: 'font-size:30px' }), el('span', { text: 'Range' })),
    el('div', { class: 'stat card' }, el('b', { text: st.psf == null ? '—' : '$' + Math.round(st.psf) }), el('span', { text: 'Median $ / SF' })),
    el('div', { class: 'stat card' }, el('b', { text: st.n }), el('span', { text: 'Comps with a cap' })))
  return el('div', null,
    el('div', { class: 'head' },
      el('div', null, el('h1', { text: 'Cap Rates' }), el('p', { class: 'muted', text: `${CAP.rows.length} comps · office & medical office · ${CAP_COUNTIES.join(', ')}` })),
      el('div', { class: 'actions' },
        el('button', { class: 'btn small', onclick: openCapImport }, 'Import CoStar CSV'),
        el('button', { class: 'btn small primary', onclick: () => openCapForm() }, '+ Add comp'))),
    filters, tiles,
    capSegments(rows),
    capMatrix(rows),
    capBenchCard(),
    capTable(rows),
    el('p', { class: 'muted cap-note', text: 'Asking caps come from active listings and usually run lower than where deals close; the broker surveys above are closer to closed-deal averages. Pro forma caps (vacant or value-add buildings) are left out of every number unless you switch them on. Click any row to edit it.' }))
}
function capSegments(rows) {
  const key = { county: r => r.county, submarket: r => r.submarket || r.city || '—', type: r => r.property_type, size: r => capSizeLabel(capSize(r.building_sf == null ? null : +r.building_sf)) }[CAP.group]
  const groups = new Map(); for (const r of rows) { const k = key(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r) }
  const segs = [...groups].map(([k, rs]) => ({ k, rs, ...capStats(rs) })).filter(s => s.n).sort((a, b) => a.med - b.med)
  const all = segs.flatMap(s => s.caps), lo = Math.floor(Math.min(4, ...all)), hi = Math.ceil(Math.max(9, ...all))
  const x = v => ((v - lo) / (hi - lo) * 100).toFixed(2) + '%'
  const ticks = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)
  const seg = el('div', { class: 'seg' }, [['county', 'County'], ['submarket', 'Submarket'], ['type', 'Type'], ['size', 'Size']].map(([k, t]) =>
    el('button', { class: CAP.group === k ? 'on' : '', onclick: () => { CAP.group = k; render({ soft: true }) } }, t)))
  return el('div', null,
    el('div', { class: 'section-title cap-sec' }, el('span', { text: 'Where caps sit' }), seg),
    el('div', { class: 'card cap-range' },
      segs.length ? [
        el('div', { class: 'cr-row cr-axis' }, el('div'), el('div', { class: 'cr-track' }, ticks.map(t => el('i', { style: `left:${x(t)}`, text: t + '%' }))), el('div'), el('div')),
        ...segs.map(s => el('div', { class: 'cr-row' },
          el('div', { class: 'cr-label', text: s.k }),
          el('div', { class: 'cr-track' },
            ticks.map(t => el('b', { class: 'cr-grid', style: `left:${x(t)}` })),
            el('span', { class: 'cr-span', style: `left:${x(s.min)};width:calc(${x(s.max)} - ${x(s.min)})` }),
            s.caps.map(v => el('span', { class: 'cr-dot', style: `left:${x(v)}`, title: capPct(v) })),
            el('span', { class: 'cr-med', style: `left:${x(s.med)}`, title: `${s.k}: median ${capPct(s.med)} · ${s.n} comp${s.n > 1 ? 's' : ''}` })),
          el('div', { class: 'cr-val', text: capPct(s.med) }),
          el('div', { class: 'cr-n muted', text: `${s.n} · ${s.psf == null ? '—' : '$' + Math.round(s.psf) + '/SF'}` }))),
        el('div', { class: 'cr-legend muted' }, el('span', { class: 'lg-med' }), 'median', el('span', { class: 'lg-dot' }), 'each comp', el('span', { class: 'lg-span' }), 'low to high')]
        : el('div', { class: 'empty', text: 'No comps with a cap rate match these filters.' })))
}
function capMatrix(rows) {
  const counted = capCounted(rows)
  const counties = [...new Set(counted.map(r => r.county))].sort((a, b) => CAP_COUNTIES.indexOf(a) - CAP_COUNTIES.indexOf(b))
  if (!counties.length) return null
  const cell = rs => { const c = rs.map(r => +r.cap_rate); return c.length ? el('td', { title: `${c.length} comp${c.length > 1 ? 's' : ''}: ${c.map(capPct).join(', ')}` }, el('b', { text: capPct(median(c)) }), el('small', { text: ` ${c.length}` })) : el('td', { class: 'muted', text: '—' }) }
  const sizes = CAP_SIZES.map(s => s[0])
  return el('div', null,
    el('div', { class: 'section-title', text: 'Median cap by county and size' }),
    el('div', { class: 'card', style: 'overflow-x:auto' }, el('table', { class: 'kpi-table cap-matrix' },
      el('thead', null, el('tr', null, el('th', { text: '' }), CAP_SIZES.map(s => el('th', { text: s[1] })), el('th', { text: 'Office' }), el('th', { text: 'Medical' }), el('th', { text: 'All' }))),
      el('tbody', null, counties.map(cn => { const rs = counted.filter(r => r.county === cn)
        return el('tr', null, el('td', { text: cn }), sizes.map(k => cell(rs.filter(r => capSize(r.building_sf == null ? null : +r.building_sf) === k))),
          cell(rs.filter(r => r.property_type === 'Office')), cell(rs.filter(r => r.property_type === 'Medical office')), cell(rs)) })))),
    el('p', { class: 'muted', style: 'font-size:12px;margin:6px 2px 0', text: 'Small number = how many comps. Hover a cell to see each cap.' }))
}
function capBenchCard() {
  if (!CAP.bench.length) return null
  const byMkt = new Map(); for (const b of CAP.bench) { if (!byMkt.has(b.market)) byMkt.set(b.market, []); byMkt.get(b.market).push(b) }
  return el('div', null,
    el('div', { class: 'section-title', text: 'Broker survey benchmarks' }),
    el('div', { class: 'cap-bench' }, [...byMkt].map(([m, bs]) => { const cur = bs[0], prev = bs[1]
      const d = prev && cur.cap_rate != null && prev.cap_rate != null ? +cur.cap_rate - +prev.cap_rate : null
      return el('a', { class: 'card cb', href: cur.source_url, target: '_blank', rel: 'noopener' },
        el('div', { class: 'cb-m', text: `${m} · ${cur.property_type}` }),
        el('div', { class: 'cb-v', text: capPct(cur.cap_rate) }),
        el('div', { class: 'cb-s muted', text: `${cur.period} · $${Math.round(cur.price_psf)}/SF${d != null ? ` · ${d >= 0 ? '+' : ''}${Math.round(d * 100)} bps vs ${prev.period}` : ''}` }),
        el('div', { class: 'cb-src muted', text: cur.source })) })))
}
function capTable(rows) {
  const cols = [['address', 'Property'], ['submarket', 'Submarket'], ['property_type', 'Type'], ['building_sf', 'SF'], ['price', 'Price'], ['price_psf', '$/SF'], ['cap', 'Cap'], ['noi', 'NOI'], ['status', 'Status'], ['source', 'Source']]
  const val = (r, k) => k === 'cap' ? (r.cap_rate == null ? null : +r.cap_rate) : ['building_sf', 'price', 'price_psf', 'noi'].includes(k) ? (r[k] == null ? null : +r[k]) : (r[k] || '')
  const sorted = [...rows].sort((a, b) => { const x = val(a, CAP.sort), y = val(b, CAP.sort); if (x == null) return 1; if (y == null) return -1; return (x > y ? 1 : x < y ? -1 : 0) * CAP.dir })
  const th = ([k, t]) => el('th', { class: 'sort' + (CAP.sort === k ? ' on' : ''), onclick: () => { if (CAP.sort === k) CAP.dir *= -1; else { CAP.sort = k; CAP.dir = 1 } render({ soft: true }) } }, t + (CAP.sort === k ? (CAP.dir > 0 ? ' ↑' : ' ↓') : ''))
  return el('div', null,
    el('div', { class: 'section-title', text: `Comps (${rows.length})` }),
    el('div', { class: 'card', style: 'overflow-x:auto' }, el('table', { class: 'kpi-table cap-table' },
      el('thead', null, el('tr', null, cols.map(th))),
      el('tbody', null, sorted.map(r => el('tr', { class: r.cap_basis === 'Pro forma' && !CAP.pf ? 'pf-off' : '', onclick: () => openCapForm(r) },
        el('td', null, el('a', { href: mapLink(r), target: '_blank', rel: 'noopener', onclick: e => e.stopPropagation(), text: r.address }), el('small', { class: 'muted', text: ' ' + (r.city || '') })),
        el('td', { text: r.submarket || '—' }),
        el('td', { text: r.property_type === 'Medical office' ? 'Medical' : 'Office' }),
        el('td', { text: num(r.building_sf) }),
        el('td', { text: r.price ? moneyShort(r.price) : '—' }),
        el('td', { text: r.price_psf ? '$' + Math.round(r.price_psf) : '—' }),
        el('td', { class: 'cap-c' }, el('b', { text: capPct(r.cap_rate) }), r.cap_basis === 'Pro forma' ? el('span', { class: 'tag', text: 'PF' }) : null),
        el('td', { text: r.noi ? moneyShort(r.noi) : '—' }),
        el('td', null, el('span', { class: 'tag ' + (r.status === 'Sold' ? 'sold' : ''), text: r.status === 'Sold' ? 'Sold ' + (r.event_date ? fmt(r.event_date, { month: 'short', year: '2-digit' }) : '') : 'Asking' })),
        el('td', null, r.source_url ? el('a', { href: r.source_url, target: '_blank', rel: 'noopener', onclick: e => e.stopPropagation(), text: r.source || 'Link' }) : (r.source || '—'), r.data_source === 'CoStar' ? el('span', { class: 'tag', text: 'CoStar' }) : null)))))))
}
function openCapForm(r = {}) {
  const editing = !!r.id
  const inp = (k, a = {}) => el('input', { value: r[k] ?? '', ...a })
  const pick = (k, opts) => el('select', null, opts.map(o => el('option', { value: o, text: o, selected: (r[k] || opts[0]) === o })))
  const f = { address: inp('address', { required: true }), city: inp('city'), county: pick('county', CAP_COUNTIES), submarket: inp('submarket', { placeholder: 'e.g. Sarasota – SMH / Downtown' }),
    property_type: pick('property_type', ['Medical office', 'Office']), building_sf: inp('building_sf', { inputmode: 'numeric' }), price: inp('price', { inputmode: 'numeric' }),
    cap_rate: inp('cap_rate', { inputmode: 'decimal', placeholder: '6.25' }), noi: inp('noi', { inputmode: 'numeric' }), cap_basis: pick('cap_basis', ['In-place', 'Pro forma']),
    status: pick('status', ['Asking', 'Sold']), event_date: inp('event_date', { type: 'date' }), source: inp('source'), source_url: inp('source_url'), notes: el('textarea', { rows: 2 }, r.notes || '') }
  const status = el('div', { class: 'muted' })
  const n = v => { v = String(v || '').replace(/[$,%\s]/g, ''); return v === '' || isNaN(+v) ? null : +v }
  const save = el('button', { class: 'btn primary', onclick: async () => {
    const row = { address: f.address.value.trim(), city: f.city.value.trim() || null, county: f.county.value, submarket: f.submarket.value.trim() || null, property_type: f.property_type.value,
      building_sf: n(f.building_sf.value), price: n(f.price.value), cap_rate: n(f.cap_rate.value), noi: n(f.noi.value), cap_basis: f.cap_basis.value, status: f.status.value,
      event_date: f.event_date.value || null, source: f.source.value.trim() || null, source_url: f.source_url.value.trim() || null, notes: f.notes.value.trim() || null }
    if (!row.address) { status.textContent = 'Address is required.'; return }
    if (row.cap_rate == null && row.noi && row.price) row.cap_rate = +(row.noi / row.price * 100).toFixed(2)
    row.price_psf = row.price && row.building_sf ? +(row.price / row.building_sf).toFixed(2) : (r.price_psf ?? null)
    save.disabled = true
    const { error } = editing ? await sb.from('cap_comps').update(row).eq('id', r.id) : await sb.from('cap_comps').insert(row)
    if (error) { status.textContent = error.message; save.disabled = false; return }
    toast(editing ? 'Comp updated' : 'Comp added'); closeDrawer(); loadCap(true)
  } }, editing ? 'Save' : 'Add comp')
  const del = editing ? el('button', { class: 'btn ghost', onclick: async () => { if (!confirm('Delete this comp?')) return; await sb.from('cap_comps').delete().eq('id', r.id); toast('Comp deleted'); closeDrawer(); loadCap(true) } }, 'Delete') : null
  const lab = (t, n) => el('label', { class: 'f' }, t, n)
  DRAWER.kind = null
  showDrawer(el('div', { class: 'stack' }, el('h2', { text: editing ? 'Edit comp' : 'Add a cap rate comp' }),
    lab('Address', f.address), el('div', { class: 'row2' }, lab('City', f.city), lab('County', f.county)), lab('Submarket', f.submarket),
    el('div', { class: 'row2' }, lab('Type', f.property_type), lab('Building SF', f.building_sf)),
    el('div', { class: 'row2' }, lab('Price', f.price), lab('NOI', f.noi)),
    el('div', { class: 'row2' }, lab('Cap rate %', f.cap_rate), lab('Cap basis', f.cap_basis)),
    el('div', { class: 'row2' }, lab('Status', f.status), lab('Sale / list date', f.event_date)),
    el('div', { class: 'row2' }, lab('Source', f.source), lab('Link', f.source_url)), lab('Notes', f.notes),
    el('p', { class: 'muted', style: 'font-size:12px', text: 'Leave cap blank and it is worked out from NOI ÷ price. $/SF is worked out from price ÷ SF.' }),
    status, el('div', { class: 'actions' }, save, del)))
}
const CAP_IMPORT = [
  ['address', 'Address', /^(property )?address$|street|property ?name/i], ['city', 'City', /^city$/i], ['county', 'County', /county/i], ['submarket', 'Submarket', /submarket/i],
  ['ptype', 'Property type', /(secondary|property) ?type|^type$|subtype/i], ['building_sf', 'Building SF', /rba|bldg ?sf|building ?(sf|size)|sq ?ft|^sf$/i],
  ['price', 'Sale price', /^(sale ?)?price$|sale ?price|sold ?price/i], ['cap_rate', 'Cap rate', /cap ?rate/i], ['noi', 'NOI', /noi|net operating/i],
  ['event_date', 'Sale date', /sale ?date|sold ?date|close/i], ['costar_id', 'CoStar comp ID', /comp ?id|property ?id|costar/i], ['occupancy', 'Occupancy %', /occup|leased/i],
]
function openCapImport() {
  const file = el('input', { type: 'file', accept: '.csv,text/csv' })
  const body = el('div', { class: 'stack' })
  file.onchange = () => { const fl = file.files[0]; if (!fl) return
    body.replaceChildren(el('div', { class: 'muted', text: 'Reading file…' }))
    Papa.parse(fl, { header: true, skipEmptyLines: true, complete: res => mapStep(res), error: e => body.replaceChildren(el('div', { class: 'err', text: e.message })) }) }
  function mapStep(res) {
    const cols = (res.meta.fields || []).filter(Boolean), used = new Set(), selects = {}
    const grid = el('div', { class: 'map-grid' }, CAP_IMPORT.map(([k, label, re]) => { const c = cols.find(c => !used.has(c) && re.test(c.trim())); if (c) used.add(c)
      selects[k] = el('select', null, el('option', { value: '', text: '— skip —' }), cols.map(x => el('option', { value: x, text: x, selected: x === c }))); return el('label', { class: 'f' }, label, selects[k]) }))
    const stat = el('select', null, ['Sold', 'Asking'].map(o => el('option', { value: o, text: o === 'Sold' ? 'Sold comps (closed sales)' : 'Asking (for-sale listings)' })))
    const status = el('div', { class: 'muted' })
    const go = el('button', { class: 'btn primary', onclick: async () => {
      go.disabled = true
      const map = Object.fromEntries(Object.entries(selects).map(([k, s]) => [k, s.value]).filter(([, v]) => v))
      if (!map.address) { status.textContent = 'Pick the address column.'; go.disabled = false; return }
      try { await runCapImport(res.data, map, stat.value, status) } catch (x) { status.textContent = 'Import failed: ' + (x.message || x); go.disabled = false }
    } }, 'Import comps')
    body.replaceChildren(el('div', { class: 'muted', text: `${res.data.length.toLocaleString()} rows. Check the column matches.` }), grid, el('label', { class: 'f' }, 'These rows are', stat), status, el('div', { class: 'actions' }, go))
  }
  DRAWER.kind = null
  showDrawer(el('div', { class: 'stack' }, el('h2', { text: 'Import CoStar comps' }),
    el('p', { class: 'muted', text: 'In CoStar, run a sale comps search (Office, your county), then Export → CSV. Office and medical rows are kept; retail, industrial and the rest are skipped. Rows already imported are skipped too.' }),
    el('label', { class: 'f' }, 'CSV file', file), body))
}
async function runCapImport(rows, map, status, out) {
  const get = (r, k) => map[k] ? String(r[map[k]] ?? '').trim() : ''
  const n = v => { v = String(v || '').replace(/[$,%\s]/g, ''); return v === '' || isNaN(+v) ? null : +v }
  const have = new Set((CAP.rows || []).filter(r => r.data_source === 'CoStar').map(r => norm(r.address) + '|' + r.status))
  const items = [], seen = new Set(); let skipType = 0, skipDup = 0
  for (const r of rows) {
    const address = get(r, 'address'); if (!address) continue
    const t = get(r, 'ptype')
    const medical = /medical|health|clinic|dental|surg|dialysis|hospital|physician/i.test(t)
    if (t && !medical && !/office/i.test(t)) { skipType++; continue }
    const key = norm(address) + '|' + status; if (have.has(key) || seen.has(key)) { skipDup++; continue }; seen.add(key)
    const city = get(r, 'city')
    let county = get(r, 'county').replace(/\s*county$/i, '').trim(); if (county) county = county[0].toUpperCase() + county.slice(1).toLowerCase()
    if (!county && city) county = CITY_COUNTY[norm(city)] || null
    if (!county) { skipType++; continue }
    const sf = n(get(r, 'building_sf')), price = n(get(r, 'price')), noi = n(get(r, 'noi'))
    let cap = n(get(r, 'cap_rate')); if (cap != null && cap < 1) cap = +(cap * 100).toFixed(2); if (cap == null && noi && price) cap = +(noi / price * 100).toFixed(2)
    const d = get(r, 'event_date'), dt = d ? new Date(d) : null
    items.push({ address, city: city || null, county, submarket: get(r, 'submarket') || city || null, property_type: medical ? 'Medical office' : 'Office',
      building_sf: sf, price, price_psf: price && sf ? +(price / sf).toFixed(2) : null, cap_rate: cap, noi, status, cap_basis: 'In-place',
      event_date: dt && !isNaN(dt) ? ymd(dt) : null, occupancy: n(get(r, 'occupancy')), costar_id: get(r, 'costar_id') || null, data_source: 'CoStar', source: 'CoStar' })
  }
  for (let i = 0; i < items.length; i += 200) { out.textContent = `Saving ${Math.min(i + 200, items.length)} of ${items.length}…`
    const { error } = await sb.from('cap_comps').insert(items.slice(i, i + 200)); if (error) throw error }
  toast(`Imported ${items.length} CoStar comp${items.length === 1 ? '' : 's'}${skipDup ? ` · ${skipDup} already in` : ''}${skipType ? ` · ${skipType} skipped (not office or no county)` : ''}`)
  closeDrawer(); CAP.src = 'all'; loadCap(true)
}

/* ---------- Talking points while calling ----------
   Pops up what you already know (past call notes, your notes) and things worth bringing up:
   the building's own last sale, recent sales nearby, a strategic analysis you delivered, a listing, and local cap rates. */
const TP_CACHE = new Map()
const milesBetween = (a, b) => { if (a?.lat == null || b?.lat == null) return null; const R = 3959, r = x => x * Math.PI / 180; const dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng); const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)) }
const isMedical = t => /medic|health|clinic|dental|surg|dialysis/i.test(t || '')
async function tpFacts(x) {
  const key = [x.address, x.city, x.county].join('|')
  if (TP_CACHE.has(key)) return TP_CACHE.get(key)
  const facts = []
  if (x.last_sale_date) {
    const yrs = Math.floor((Date.now() - new Date(x.last_sale_date)) / 3.156e10)
    facts.push({ k: 'Their purchase', t: `Bought ${fmt(x.last_sale_date, { month: 'short', year: 'numeric' })}${x.last_sale_price ? ' for ' + moneyShort(x.last_sale_price) : ''}${yrs >= 1 ? ` — ${yrs} year${yrs > 1 ? 's' : ''} of hold` : ''}` })
  }
  const since = new Date(); since.setMonth(since.getMonth() - 18)
  const jobs = []
  if (x.county) jobs.push(sb.from('market_sales').select('sale_date,address,city,lat,lng,product_type,building_sf,price,price_psf,cap_rate,buyer').eq('county', x.county).gte('sale_date', ymd(since)).order('sale_date', { ascending: false }).limit(60).then(({ data }) => {
    const mine = norm(x.address)
    const rows = (data || []).filter(s => s.price && norm(s.address) !== mine && !/^land/i.test(s.product_type || ''))
      .map(s => ({ ...s, mi: milesBetween(x, s), same: isMedical(s.product_type) === isMedical(x.product_type) }))
      .sort((a, b) => (b.same - a.same) || ((a.mi ?? 99) - (b.mi ?? 99)) || String(b.sale_date).localeCompare(String(a.sale_date))).slice(0, 3)
    for (const s of rows) facts.push({ k: 'Recent sale nearby', t: `${s.address}${s.city ? ', ' + s.city : ''} sold ${fmt(s.sale_date, { month: 'short', year: 'numeric' })} for ${moneyShort(s.price)}${s.price_psf ? ` ($${Math.round(s.price_psf)}/SF)` : ''}${s.cap_rate ? ` at a ${capPct(s.cap_rate)} cap` : ''}${s.mi != null ? ` · ${s.mi.toFixed(1)} mi away` : ''}`, href: mapLink(s) })
  }))
  if (x.address) jobs.push(sb.from('listings').select('list_price,price_psf,list_date,listing_firm,status').ilike('property_address', x.address.split(/\s+/).slice(0, 3).join(' ') + '%').limit(1).then(({ data }) => {
    const l = data?.[0]; if (!l) return
    const days = l.list_date ? Math.round((Date.now() - new Date(l.list_date)) / 864e5) : null
    facts.push({ k: 'On the market', t: `Listed${l.listing_firm ? ' with ' + l.listing_firm : ''}${l.list_price ? ' at ' + moneyShort(l.list_price) : ''}${days ? ` — ${days} days on market` : ''}${l.status ? ' (' + l.status + ')' : ''}` })
  }))
  if (x.county) jobs.push(sb.from('cap_comps').select('cap_rate,property_type,cap_basis').eq('county', x.county).not('cap_rate', 'is', null).neq('cap_basis', 'Pro forma').then(({ data }) => {
    const type = isMedical(x.product_type) ? 'Medical office' : 'Office'
    let rows = (data || []).filter(r => r.property_type === type); if (rows.length < 3) rows = data || []
    if (rows.length >= 3) facts.push({ k: 'Cap rates', t: `${rows === data ? 'Office & medical' : type} in ${x.county}: median ${capPct(median(rows.map(r => +r.cap_rate)))} asking across ${rows.length} comps` })
  }))
  await Promise.race([Promise.all(jobs.map(j => Promise.resolve(j).catch(() => { }))), new Promise(r => setTimeout(r, 6000))]) // never leave the panel spinning
  const order = ['Their purchase', 'Strategic analysis', 'On the market', 'Recent sale nearby', 'Cap rates']
  facts.sort((a, b) => order.indexOf(a.k) - order.indexOf(b.k))
  TP_CACHE.set(key, facts); setTimeout(() => TP_CACHE.delete(key), 10 * 60 * 1000)
  return facts
}
// notes: [{ d: date, t: text }] newest first; extra: facts known up front (e.g. a strategic analysis)
function talkingPoints(x, notes = [], extra = []) {
  const notesBox = notes.length ? el('div', { class: 'tp-sec' }, el('div', { class: 'tp-h', text: 'From your past calls & notes' }),
    notes.slice(0, 5).map(n => el('div', { class: 'tp-note' }, n.d ? el('b', { text: fmt(n.d, { month: 'short', day: 'numeric', year: '2-digit' }) }) : null, el('span', { text: n.t })))) : el('div', { class: 'tp-sec' }, el('div', { class: 'tp-h', text: 'From your past calls & notes' }), el('div', { class: 'tp-empty', text: 'First conversation — nothing logged yet.' }))
  const facts = el('div', { class: 'tp-sec' }, el('div', { class: 'tp-h', text: 'Worth bringing up' }), el('div', { class: 'tp-empty', text: 'Looking up sales and comps…' }))
  const paint = list => facts.replaceChildren(el('div', { class: 'tp-h', text: 'Worth bringing up' }),
    ...(list.length ? list.map(f => el('div', { class: 'tp-fact' }, el('i', { text: f.k }), f.href ? el('a', { href: f.href, target: '_blank', rel: 'noopener', text: f.t }) : el('span', { text: f.t }))) : [el('div', { class: 'tp-empty', text: 'Nothing new to point to on this one.' })]))
  tpFacts(x).then(list => paint([...extra, ...list])).catch(() => paint(extra))
  return el('div', { class: 'tpoints' }, notesBox, facts)
}
// Contact (Call Mode): past conversations + contact notes; strategic analysis if one was delivered
function contactTalking(c) {
  const p = primaryProp(c) || {}
  const convs = convosFor(c.id).filter(v => !isText(v.notes) && v.notes)
  const notes = convs.map(v => ({ d: v.talked_on, t: String(v.notes).slice(0, 260) }))
  if (c.next_note) notes.unshift({ d: null, t: 'Next step: ' + c.next_note })
  if (c.notes) notes.push({ d: null, t: String(c.notes).slice(0, 260) })
  const extra = []
  const sa = convs.find(v => /strategic analysis|\bbov\b|valuation|broker opinion/i.test(v.notes))
  if (propsFor(c.id).some(x => ['BOV', 'Listing'].includes(x.stage)) || sa) extra.push({ k: 'Strategic analysis', t: sa ? `You talked about / delivered a strategic analysis on ${fmt(sa.talked_on, LONG)} — ask what they thought of it` : 'You delivered a strategic analysis on this building — ask what they thought of it' })
  return talkingPoints({ address: p.address || c.address, city: p.city || c.city, county: p.county || c.county, lat: p.lat, lng: p.lng, product_type: p.product_type, last_sale_date: p.last_sale_date, last_sale_price: p.last_sale_price }, notes, extra)
}
// Prospect owner on a building: their past call notes, callback note, owner/building notes
function prospectTalking(r, b) {
  const calls = [...(r?.prospect_calls || [])].filter(k => k.notes).sort((a, z) => String(z.called_at).localeCompare(String(a.called_at)))
  const notes = calls.map(k => ({ d: k.called_at, t: `${k.outcome ? k.outcome + ' — ' : ''}${String(k.notes).slice(0, 240)}` }))
  if (r?.callback_note) notes.unshift({ d: r.next_attempt_on, t: 'Callback: ' + r.callback_note })
  if (r?.notes) notes.push({ d: null, t: String(r.notes).slice(0, 240) })
  if (b?.notes) notes.push({ d: null, t: 'Building: ' + String(b.notes).slice(0, 240) })
  return talkingPoints({ address: b?.address, city: b?.city, county: b?.county, lat: b?.lat, lng: b?.lng, product_type: b?.product_type, last_sale_date: b?.last_sale_date, last_sale_price: b?.last_sale_price }, notes)
}
const TPP = { node: null, key: null }
function showProspectTalking(r, b) {
  const key = (r?.id || '') + '|' + (b?.id || '')
  if (TPP.node && TPP.key === key) return
  hideProspectTalking()
  TPP.key = key
  TPP.node = el('aside', { class: 'tpanel' },
    el('div', { class: 'tp-top' }, el('div', null, el('div', { class: 'eyebrow', text: 'On this call' }), el('h3', { text: r?.owner_name || 'Owner' }), bAddrLink(b)),
      el('button', { class: 'btn small ghost', onclick: hideProspectTalking }, 'Hide')),
    prospectTalking(r, b))
  document.body.append(TPP.node)
}
function hideProspectTalking() { TPP.node?.remove(); TPP.node = null; TPP.key = null }

/* ---------- Import list tab ---------- */
const IMPORT = { node: null, loaded: false }
function importView() {
  if (!IMPORT.loaded) { IMPORT.loaded = true; sb.rpc('prospect_list_names').then(({ data }) => { if (!data) return; P.lists = data
    document.getElementById('import-lists')?.replaceChildren(...data.map(l => el('option', { value: l.list_name }))); if (S.tab === 'import') render({ soft: true }) }) }
  if (!IMPORT.node) IMPORT.node = importPanel() // kept across live refreshes so a half-finished import isn't wiped
  const lists = P.lists || []
  return el('div', null,
    el('div', { class: 'head' }, el('div', null, el('h1', { text: 'Import list' }), el('p', { class: 'muted', text: 'Upload a CSV of owners — it lands on Prospects as its own call list' }))),
    el('div', { class: 'card', style: 'padding:20px 22px' }, IMPORT.node),
    lists.length ? el('div', null,
      el('div', { class: 'section-title', text: 'Your lists' }),
      el('div', { class: 'card' }, el('ul', { class: 'list' }, lists.map(l => el('li', { class: 'item', onclick: () => { P.list = l.list_name; try { localStorage.setItem('pList', l.list_name) } catch { } ; Object.assign(P, { page: 0 }); refreshProspects(); go('prospects') } },
        el('div', { class: 'who' }, el('div', { class: 'name', text: l.list_name }), el('div', { class: 'sub', text: `${Number(l.to_call).toLocaleString()} to call · ${Number(l.total).toLocaleString()} buildings` })),
        el('span', { class: 'muted', text: 'Open ›' })))))) : null)
}
boot()

// Dev-only hook for testing Call Mode without signing in (removed from production builds)
if (import.meta.env.DEV) window.__cm = { openListen, paintReview, LISTEN, S, BT, bestTimesSection, render, openContact, KPI, buildingDetail, showDrawer, BCTX, CAP, BLOCK, paintBlockBar, blockOutcome, bAddrLink, plPaint, PL, showProspectTalking, openListen, toggleInstitutional, P, offerInvite, pushUndo, UNDO }
