// Fetches recent Garmin Connect activities with a Personal API key and writes them,
// encrypted with a passphrase, to data/activities.enc for the app to read.
// Needs two repository secrets: GARMIN_API_KEY and SYNC_PASSPHRASE.
import { pbkdf2Sync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';

const BASE = process.env.GARMIN_BASE || 'https://personal.connectapi.garmin.com';
const KEY = (process.env.GARMIN_API_KEY || '').trim();
const PASS = (process.env.SYNC_PASSPHRASE || '').trim();
const FILE = 'data/activities.enc';
const DAYS_BACK = 150, ITER = 250000;

if (!KEY || !PASS) { console.log('Not set up yet: add the GARMIN_API_KEY and SYNC_PASSPHRASE secrets. Nothing to do.'); process.exit(0); }

const derive = salt => pbkdf2Sync(PASS, salt, ITER, 32, 'sha256');
function encrypt(obj) {
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv('aes-256-gcm', derive(salt), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final(), c.getAuthTag()]);
  return JSON.stringify({ v: 1, iter: ITER, salt: salt.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64') });
}
function decrypt(text) {
  const f = JSON.parse(text), ct = Buffer.from(f.ct, 'base64'), d = createDecipheriv('aes-256-gcm', derive(Buffer.from(f.salt, 'base64')), Buffer.from(f.iv, 'base64'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8'));
}

let old = null;
if (existsSync(FILE)) { try { old = decrypt(readFileSync(FILE, 'utf8')); } catch { console.log('Existing data file could not be opened with this passphrase. Starting fresh.'); } }

async function getToken() {
  const now = Date.now() / 1000;
  if (old && old.token && old.tokenExp - now > 3600) return { token: old.token, exp: old.tokenExp, fresh: false };
  const r = await fetch(BASE + '/personalapitoken-service/personal-api/personal-api-key/token', { method: 'POST', headers: { Authorization: 'ApiKey ' + KEY } });
  if (!r.ok) throw new Error('Garmin refused the API key (HTTP ' + r.status + '). It may have expired: create a new key in Garmin Connect and update the GARMIN_API_KEY secret.');
  const token = (await r.text()).trim().replace(/^"|"$/g, '');
  let exp = now + 23 * 3600;
  try { exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp || exp; } catch {}
  return { token, exp, fresh: true };
}

const pad = n => String(n).padStart(2, '0');
const localDate = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
function sportOf(t) {
  t = String(t || '').toLowerCase();
  if (/multi/.test(t)) return null;
  if (/swim/.test(t)) return 'swim';
  if (/cycl|bik|ride/.test(t)) return 'bike';
  if (/run/.test(t)) return 'run';
  if (/strength|weight/.test(t)) return 'strength';
  return null;
}
function mapActivity(a) {
  const type = a.activityType && typeof a.activityType === 'object' ? (a.activityType.typeKey || a.activityType.key || a.activityType.name) : (a.activityType || a.activityTypeKey || a.type || a.sportType);
  const sport = sportOf(type); if (!sport) return null;
  const st = a.startTimeLocal ?? a.startTimeGMT ?? a.startTime ?? a.beginTimestamp ?? a.startTimeInSeconds;
  let date = null;
  if (typeof st === 'string') date = st.slice(0, 10);
  else if (typeof st === 'number') date = localDate(new Date(st < 1e11 ? st * 1000 : st));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  let secs = a.movingDuration ?? a.duration ?? a.elapsedDuration ?? a.durationInSeconds ?? 0;
  if (secs > 200000) secs /= 1000;
  const dist = a.distance ?? a.distanceInMeters ?? 0;
  return { id: a.activityId ?? a.id ?? a.summaryId ?? date + sport + Math.round(secs), sport, date, min: Math.round(secs / 60), dist: Math.round(dist || 0), name: String(a.activityName ?? a.name ?? sport).slice(0, 60) };
}

const { token, exp, fresh } = await getToken();
const startDate = localDate(new Date(Date.now() - DAYS_BACK * 864e5));
const raw = [];
for (let start = 0; start < 1000; start += 50) {
  const r = await fetch(`${BASE}/activitylist-service/activities/search/activities?start=${start}&limit=50&startDate=${startDate}`, { headers: { Authorization: 'Bearer ' + token } });
  if (r.status === 429) { console.log('Garmin asked us to slow down. Will try again next run.'); process.exit(0); }
  if (!r.ok) throw new Error('Garmin activity request failed (HTTP ' + r.status + ').');
  const j = await r.json(), list = Array.isArray(j) ? j : (j.activities || j.activityList || j.items || []);
  raw.push(...list);
  if (list.length < 50) break;
}
if (raw[0]) console.log('Fields Garmin returned per activity:', Object.keys(raw[0]).join(', '));
const acts = raw.map(mapActivity).filter(Boolean).sort((a, b) => (a.date < b.date ? 1 : -1));
console.log(`Garmin returned ${raw.length} activities; ${acts.length} are swim, bike, run or gym sessions.`);
if (raw.length && !acts.length) console.log('Warning: none could be read. The field names above help diagnose this.');

const same = old && JSON.stringify(old.acts) === JSON.stringify(acts);
if (same && !fresh) { console.log('No changes.'); process.exit(0); }
mkdirSync('data', { recursive: true });
writeFileSync(FILE, encrypt({ updated: same && old.updated ? old.updated : new Date().toISOString(), checked: new Date().toISOString(), token, tokenExp: exp, acts }));
console.log('Saved encrypted activity data.');
