/* Safe to re-run: admins get permanent Charter; other existing users without a plan record get a 14-day Pro trial.
   Prints counts only (Actions logs on a public repo are public). */
const admin = require('firebase-admin');
admin.initializeApp({ projectId: process.env.PROJECT_ID });
const db = admin.firestore();
const DAY = 86400000, TRIAL_DAYS = 14, ADMIN_UNTIL = Date.UTC(2100, 0, 1);
const list = k => (process.env[k] || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
const ADMIN_EMAILS = list('ADMIN_EMAILS'), ADMIN_PHONES = list('ADMIN_PHONES');
const isAdmin = u => (u.phoneNumber && ADMIN_PHONES.includes(u.phoneNumber.toLowerCase())) ||
  (u.email && u.emailVerified && ADMIN_EMAILS.includes(u.email.toLowerCase())) || !!(u.customClaims && u.customClaims.admin);
(async () => {
  const users = await db.collection('users').get();
  let added = 0, admins = 0;
  for (const u of users.docs) {
    const ref = db.collection('entitlements').doc(u.id);
    let au = null; try { au = await admin.auth().getUser(u.id); } catch (e) { /* no auth record */ }
    if (au && isAdmin(au)) {
      if (!(au.customClaims && au.customClaims.admin)) await admin.auth().setCustomUserClaims(au.uid, Object.assign({}, au.customClaims, { admin: true }));
      await ref.set({ plan: 'charter', trial: false, source: 'admin', until: admin.firestore.Timestamp.fromMillis(ADMIN_UNTIL),
        updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      admins++; continue;
    }
    if ((await ref.get()).exists) continue;
    await ref.set({
      plan: 'pro', trial: true, source: 'trial-backfill',
      until: admin.firestore.Timestamp.fromMillis(Date.now() + TRIAL_DAYS * DAY),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    added++;
  }
  console.log(`users: ${users.size} | trials added: ${added} | admins set to permanent Charter: ${admins}`);
})().catch(e => { console.error('backfill failed:', e.message); process.exit(1); });
