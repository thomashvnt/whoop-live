// Turns raw Whoop records into one row per day, using the same day rule as the site.
import { whoopGet } from './whoop.js';

const r = (v, d = 0) => (v == null || isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
const hrs = (ms) => (ms == null ? null : r(ms / 36e5, 2));
const kcal = (kj) => (kj == null ? null : r(kj / 4.184));
function offset(tz) { const m = /^([+-])(\d\d):?(\d\d)$/.exec(tz || ''); return m ? (m[1] === '-' ? -1 : 1) * (m[2] * 60 + +m[3]) * 60e3 : 0; }
const day = (iso, tz, shift = 0) => new Date(Date.parse(iso) + offset(tz) + shift).toISOString().slice(0, 10);
const local = (iso, tz) => (iso ? new Date(Date.parse(iso) + offset(tz)).toISOString().slice(0, 19) + (/^[+-]/.test(tz || '') ? tz : 'Z') : null);

async function all(access, path, start) {
  const out = []; let next, page = 0;
  do {
    const j = await whoopGet(access, path, { limit: 25, start, ...(next ? { nextToken: next } : {}) });
    out.push(...(j.records || [])); next = j.next_token;
  } while (next && ++page < 8);
  return out;
}

export async function summary(access, days) {
  const start = new Date(Date.now() - (days + 1) * 864e5).toISOString();
  const [cycles, recs, sleeps, works] = await Promise.all(['/cycle', '/recovery', '/activity/sleep', '/activity/workout'].map((p) => all(access, p, start)));
  const rec = Object.fromEntries(recs.map((x) => [x.cycle_id, x.score || {}]));
  const nights = sleeps.filter((s) => !s.nap);
  const rows = {};
  for (const c of cycles) {
    const date = day(c.start, c.timezone_offset, 6 * 36e5), sc = c.score || {}, q = rec[c.id] || {};
    const s = nights.find((n) => n.cycle_id === c.id) || nights.find((n) => day(n.end, n.timezone_offset) === date);
    const ss = s?.score || {}, st = ss.stage_summary || {};
    const asleep = st.total_in_bed_time_milli == null ? null : st.total_in_bed_time_milli - (st.total_awake_time_milli || 0) - (st.total_no_data_time_milli || 0);
    rows[date] = {
      date, in_progress: !c.end, recovery: r(q.recovery_score), hrv_ms: r(q.hrv_rmssd_milli, 1), resting_hr: r(q.resting_heart_rate), spo2: r(q.spo2_percentage, 1),
      skin_temp_f: q.skin_temp_celsius == null ? null : r(q.skin_temp_celsius * 1.8 + 32, 1), strain: r(sc.strain, 1), calories: kcal(sc.kilojoule), avg_hr: r(sc.average_heart_rate), max_hr: r(sc.max_heart_rate), steps: sc.step_count ?? c.step_count ?? null,
      sleep: s ? { hours: hrs(asleep), score: r(ss.sleep_performance_percentage), bed: local(s.start, s.timezone_offset), wake: local(s.end, s.timezone_offset), deep: hrs(st.total_slow_wave_sleep_time_milli), rem: hrs(st.total_rem_sleep_time_milli), light: hrs(st.total_light_sleep_time_milli), disturbances: st.disturbance_count ?? null, breathing: r(ss.respiratory_rate, 1) } : null,
    };
  }
  return {
    checked_at: new Date().toISOString(),
    days: Object.values(rows).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-days),
    workouts: works.map((w) => ({ id: String(w.id), date: day(w.start, w.timezone_offset), sport: w.sport_name || 'Activity', minutes: r((Date.parse(w.end) - Date.parse(w.start)) / 6e4), strain: r(w.score?.strain, 1), calories: kcal(w.score?.kilojoule), avg_hr: r(w.score?.average_heart_rate), max_hr: r(w.score?.max_heart_rate) })).sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
}
