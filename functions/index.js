/* Ora Tautai Cloud Functions: trials, checkout, payments, admin, account deletion. */
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');
const bci = require('./bci');

admin.initializeApp();
const db = admin.firestore();
setGlobalOptions({ region: 'australia-southeast1', maxInstances: 5 });

// Keep in step with js/config.js (prices are checked here so they can't be changed in the browser).
const CURRENCY = 'NZD';
const TRIAL_DAYS = 14;
const PRICES = {
  pro: { name: 'Pro', monthly: 9.99, yearly: 99 },
  charter: { name: 'Charter', monthly: 29.99, yearly: 299 }
};
const env = k => (process.env[k] || '').trim();
const list = k => env(k).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const bciCfg = () => ({ enabled: env('BCI_ENABLED'), merchantId: env('BCI_MERCHANT_ID'), apiKey: env('BCI_API_KEY'), gatewayUrl: env('BCI_GATEWAY_URL') });
const DAY = 86400000;
// Default admin account (Google sign-in). More can be added with the ADMIN_EMAILS secret.
const DEFAULT_ADMIN_EMAILS = ['leanpacifictechnology@gmail.com'];
// Public email providers can never be admin domains.
const PUBLIC_DOMAINS = ['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'yahoo.com', 'icloud.com', 'live.com'];

/** Admin if: phone in ADMIN_PHONES, or a Google-verified email that is the default admin, in ADMIN_EMAILS, or on a company ADMIN_DOMAINS domain. */
function isAdminUser(u) {
  const phone = (u.phoneNumber || '').toLowerCase();
  if (phone && list('ADMIN_PHONES').includes(phone)) return true;
  const email = (u.email || '').toLowerCase();
  if (!email || !u.emailVerified) return false;
  const domains = list('ADMIN_DOMAINS').filter(d => !PUBLIC_DOMAINS.includes(d));
  return DEFAULT_ADMIN_EMAILS.includes(email) || list('ADMIN_EMAILS').includes(email) || domains.includes(email.split('@')[1]);
}
async function applyAdmin(uid) {
  const u = await admin.auth().getUser(uid);
  const isAdm = isAdminUser(u) || !!(u.customClaims && u.customClaims.admin);
  if (isAdm && !(u.customClaims && u.customClaims.admin)) {
    await admin.auth().setCustomUserClaims(uid, Object.assign({}, u.customClaims, { admin: true }));
  }
  if (isAdm) await adminCharter(uid);
  return isAdm;
}

// Admins keep full Charter access permanently (never a trial).
const ADMIN_UNTIL = Date.UTC(2100, 0, 1);
async function adminCharter(uid) {
  const ref = db.collection('entitlements').doc(uid);
  const c = (await ref.get()).data();
  if (c && c.plan === 'charter' && !c.trial && c.source === 'admin' && c.until && c.until.toMillis() >= ADMIN_UNTIL) return;
  await ref.set({
    plan: 'charter', trial: false, source: 'admin',
    until: admin.firestore.Timestamp.fromMillis(ADMIN_UNTIL),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  }, { merge: true });
}

function addMonths(fromMs, months) {
  const d = new Date(fromMs); d.setUTCMonth(d.getUTCMonth() + months); return d.getTime();
}
function needAuth(req) { if (!req.auth) throw new HttpsError('unauthenticated', 'Please log in first.'); return req.auth; }
function needAdmin(req) { const a = needAuth(req); if (!a.token.admin) throw new HttpsError('permission-denied', 'Admins only.'); return a; }

/** Extend (or switch) a user's plan. */
async function grant(uid, plan, months, source, extra) {
  const ref = db.collection('entitlements').doc(uid);
  await db.runTransaction(async tx => {
    const cur = await tx.get(ref), now = Date.now();
    const c = cur.exists ? cur.data() : null;
    const curUntil = c && c.until ? c.until.toMillis() : 0;
    // paid time stacks on top of remaining paid time; a trial is replaced
    const start = (c && !c.trial && curUntil > now) ? curUntil : now;
    const until = months > 0 ? addMonths(start, months) : now;
    tx.set(ref, Object.assign({
      plan: months > 0 ? plan : 'free', until: admin.firestore.Timestamp.fromMillis(until),
      trial: false, source, updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, extra || {}));
  });
}

// New account -> free trial (+ admin flag for the owner's phone/email).
exports.onUserCreated = onDocumentCreated('users/{uid}', async event => {
  const uid = event.params.uid, data = event.data ? event.data.data() : {};
  const ref = db.collection('entitlements').doc(uid);
  const ex = await ref.get();
  if (!ex.exists) {
    await ref.set({
      plan: 'pro', trial: true, source: 'trial',
      until: admin.firestore.Timestamp.fromMillis(Date.now() + TRIAL_DAYS * DAY),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
  }
  try { await applyAdmin(uid); } catch (e) { console.error('admin check', e); }
});

// Start a payment: card (BCI hosted page) if switched on, otherwise bank transfer reference.
exports.createCheckout = onCall(async req => {
  const a = needAuth(req);
  const { plan, period, returnUrl } = req.data || {};
  const p = PRICES[plan];
  if (!p || !['monthly', 'yearly'].includes(period)) throw new HttpsError('invalid-argument', 'Unknown plan.');
  const amount = p[period];
  const prof = (await db.collection('users').doc(a.uid).get()).data() || {};
  const reference = 'OT-' + Math.random().toString(36).slice(2, 8).toUpperCase();
  const pay = db.collection('payments').doc();
  const rec = {
    uid: a.uid, plan, planName: p.name, period, months: period === 'yearly' ? 12 : 1, amount, currency: CURRENCY,
    reference, status: 'pending', method: 'bank-transfer', name: prof.name || '', phone: a.token.phone_number || prof.phone || '',
    email: prof.email || a.token.email || '', createdAt: admin.firestore.FieldValue.serverTimestamp()
  };
  const cfg = bciCfg();
  if (bci.configured(cfg)) {
    rec.method = 'card';
    await pay.set(rec);
    const notifyUrl = `https://australia-southeast1-${process.env.GCLOUD_PROJECT}.cloudfunctions.net/bciNotify`;
    const s = await bci.createSession(cfg, {
      paymentId: pay.id, reference, amount, currency: CURRENCY, description: `Ora Tautai ${p.name} (${period})`,
      email: rec.email, returnUrl: notifyUrl + '?return=' + encodeURIComponent(returnUrl || ''), notifyUrl
    });
    return { url: s.url };
  }
  await pay.set(rec);
  return { manual: true, reference, amount, planName: p.name, period };
});

// Card gateway callback / customer return.
exports.bciNotify = onRequest(async (req, res) => {
  let ok = false;
  try {
    const r = await bci.verify(bciCfg(), req);
    if (r && r.paymentId && r.success) { await activate(r.paymentId, 'card'); ok = true; }
    else if (r && r.paymentId) await db.collection('payments').doc(r.paymentId).set({ status: 'failed' }, { merge: true });
  } catch (e) { console.error('bciNotify', e); }
  const back = req.query.return;
  if (back && /^https:\/\//.test(back)) res.redirect(back + '?payment=' + (ok ? 'success' : 'failed'));
  else res.status(200).send(ok ? 'OK' : 'NOT OK');
});

async function activate(paymentId, method) {
  const ref = db.collection('payments').doc(paymentId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError('not-found', 'Payment not found.');
  const p = snap.data();
  if (p.status === 'paid') return p;
  await grant(p.uid, p.plan, p.months, method === 'card' ? 'card' : 'bank-transfer', { lastPayment: paymentId });
  await ref.set({ status: 'paid', paidAt: admin.firestore.FieldValue.serverTimestamp(), confirmedBy: method }, { merge: true });
  return p;
}

// Called by the app after login, so existing admin accounts get their admin flag too.
exports.checkAdmin = onCall(async req => {
  const { uid } = needAuth(req);
  return { admin: await applyAdmin(uid) };
});

exports.adminConfirmPayment = onCall(async req => {
  needAdmin(req);
  await activate((req.data || {}).paymentId, 'admin');
  return { ok: true };
});

exports.adminSetPlan = onCall(async req => {
  needAdmin(req);
  const { uid, plan, months } = req.data || {};
  if (!uid || !['pro', 'charter', 'free'].includes(plan)) throw new HttpsError('invalid-argument', 'Bad request.');
  await grant(uid, plan, plan === 'free' ? 0 : Math.max(1, Math.min(36, +months || 1)), 'admin');
  return { ok: true };
});

// App store rules require users can delete their account from inside the app.
exports.deleteMyAccount = onCall(async req => {
  const { uid } = needAuth(req);
  const user = db.collection('users').doc(uid);
  for (const sub of ['marks', 'catches']) {
    const docs = await user.collection(sub).listDocuments();
    for (let i = 0; i < docs.length; i += 400) {
      const b = db.batch(); docs.slice(i, i + 400).forEach(d => b.delete(d)); await b.commit();
    }
  }
  await user.delete();
  await db.collection('entitlements').doc(uid).delete();
  await admin.auth().deleteUser(uid);
  return { ok: true };
});
