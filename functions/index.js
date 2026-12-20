'use strict';

const admin = require('firebase-admin');

const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  databaseURL: 'https://family-shopping-9f8a6-default-rtdb.firebaseio.com',
});

const SITE_URL = 'https://Amartzi83.github.io/family-shopping';

// ── Date helpers ──────────────────────────────────────────
function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function israelDateStr(utcMs) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(utcMs));
}

function israelOffsetMs(date) {
  const utcStr = date.toLocaleString('en-US', { timeZone: 'UTC' });
  const ilStr  = date.toLocaleString('en-US', { timeZone: 'Asia/Jerusalem' });
  return new Date(ilStr) - new Date(utcStr);
}

function occursOn(ev, dateString) {
  if (ev.exceptions && ev.exceptions[dateString]) return false; // occurrence changed or deleted on its own
  if (dateString < ev.date) return false;
  if (ev.endDate && dateString > ev.endDate) return false;
  if (!ev.repeat || ev.repeat === 'none') return ev.date === dateString;
  if (ev.repeat === 'range' || ev.repeat === 'daily') return true;

  const base   = parseDate(ev.date);
  const target = parseDate(dateString);
  const diff   = Math.round((target - base) / 86400000);

  if (ev.repeat === 'weekly')  return diff % 7 === 0;
  if (ev.repeat === 'monthly') {
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    return Math.min(base.getDate(), last) === target.getDate(); // the 31st falls on the last day of short months
  }
  if (ev.repeat === 'custom')  return diff % (ev.customDays || 7) === 0;
  return false;
}

const db        = admin.database();
const messaging = admin.messaging();

// Live listeners keep a synced local copy, so polling every 30s costs only the diffs
const cache = { events: {}, tokens: {}, sent: {}, deleted: {} };
function watch(path, key) {
  return new Promise(resolve => {
    db.ref(path).on('value', snap => { cache[key] = snap.val() || {}; resolve(); });
  });
}

async function checkReminders() {
  const now = Date.now();

  const windowStart = now - 10 * 60 * 1000;
  const windowEnd   = now + 30 * 1000;

  const events     = cache.events;
  const allTokens  = cache.tokens;
  const sentNotifs = cache.sent;

  const newSent  = {};
  const promises = [];

  const checkDates = [israelDateStr(now), israelDateStr(now + 86400000)];

  for (const [evKey, ev] of Object.entries(events)) {
    if (cache.deleted[evKey] || !ev || !ev.date) continue; // deleted in the app
    if (ev.allDay || !ev.time || !ev.members) continue;

    for (const dateString of checkDates) {
      if (!occursOn(ev, dateString)) continue;

      const [h, m] = ev.time.split(':').map(Number);
      const evDt   = parseDate(dateString);
      evDt.setHours(h, m, 0, 0);
      const offset  = israelOffsetMs(evDt);
      const baseUtc = evDt.getTime() - offset;

      const advArr = Array.isArray(ev.advanceMins)
        ? ev.advanceMins
        : [typeof ev.advanceMins === 'number' ? ev.advanceMins : 0];

      for (const adv of advArr) {
        const fireAt = baseUtc - adv * 60000;
        if (fireAt < windowStart || fireAt > windowEnd) continue;

        const notifKey = `${evKey}_${dateString}_${h}${String(m).padStart(2,'0')}_${adv}`;
        if (sentNotifs[notifKey]) continue;
        newSent[notifKey] = now;

        const advTxt     = adv > 0 ? ` — בעוד ${adv >= 60 ? (adv/60)+"שע'" : adv+"ד'"}` : '';
        const notifTitle = ev.title;
        const notifBody  = `${ev.time}${advTxt}`;

        console.log(`"${ev.title}" ${dateString} ${ev.time} adv=${adv} → members: ${ev.members.join(', ')}`);
        const sentTokens = new Set(); // one push per device, even if its token is saved twice
        for (const member of ev.members) {
          const memberTokens = allTokens[member] || {};
          if (!Object.keys(memberTokens).length) console.log(`  ${member}: no registered devices`);
          for (const [deviceId, token] of Object.entries(memberTokens)) {
            if (!token || typeof token !== 'string') continue;
            if (sentTokens.has(token)) {
              console.log(`  ${member}/${deviceId}: duplicate token, skipped`);
              continue;
            }
            sentTokens.add(token);

            promises.push(
              messaging.send({
                token,
                notification: { title: notifTitle, body: notifBody },
                webpush: {
                  notification: { requireInteraction: true, dir: 'rtl', lang: 'he', tag: notifKey, vibrate: [200,100,200], icon: `${SITE_URL}/icon-192.png`, badge: `${SITE_URL}/icon-192.png` },
                  fcmOptions: { link: `${SITE_URL}/calendar.html` },
                },
              }).then(id => db.ref(`notif_debug/${notifKey}/${member}_${deviceId}`).set(`OK ${id}`))
              .catch(err => {
                db.ref(`notif_debug/${notifKey}/${member}_${deviceId}`).set(`FAILED ${err.code} ${err.message}`);
                if (
                  err.code === 'messaging/registration-token-not-registered' ||
                  err.code === 'messaging/invalid-registration-token'
                ) {
                  return db.ref(`fcm_tokens/${member}/${deviceId}`).remove();
                }
              })
            );
          }
        }
      }
    }
  }

  if (Object.keys(newSent).length > 0) {
    Object.assign(cache.sent, newSent);
    await db.ref('sent_notifs').update(newSent);
    const ilNow = new Intl.DateTimeFormat('he-IL', { timeZone:'Asia/Jerusalem', hour:'2-digit', minute:'2-digit' }).format(new Date(now));
    console.log(`${ilNow} Sent:`, Object.keys(newSent));
  }

  const threeDaysAgo = now - 3 * 86400000;
  const cleanup = Object.entries(sentNotifs)
    .filter(([, ts]) => ts < threeDaysAgo)
    .map(([k]) => db.ref(`sent_notifs/${k}`).remove());

  await Promise.all([...promises, ...cleanup]);
}

async function main() {
  await Promise.all([
    watch('calendar/events', 'events'),
    watch('calendar/deleted', 'deleted'),
    watch('fcm_tokens', 'tokens'),
    watch('sent_notifs', 'sent'),
  ]);
  console.log(`Events: ${Object.keys(cache.events).length}, FCM members: ${Object.keys(cache.tokens).join(', ')}`);

  const stopAt = Date.now() + Number(process.env.LOOP_MINUTES || 0) * 60000;
  do {
    try { await checkReminders(); } catch (e) { console.error(e); }
    if (Date.now() >= stopAt) break;
    await new Promise(r => setTimeout(r, 30000));
  } while (Date.now() < stopAt);
  console.log('Loop finished');
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
