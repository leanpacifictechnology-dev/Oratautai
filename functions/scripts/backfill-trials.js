/* One-off, safe to re-run: give every existing user without a plan record a 14-day Pro trial.
   Prints counts only (Actions logs on a public repo are public). */
const admin = require('firebase-admin');
admin.initializeApp({ projectId: process.env.PROJECT_ID });
const db = admin.firestore();
const DAY = 86400000, TRIAL_DAYS = 14;
(async () => {
  const users = await db.collection('users').get();
  let added = 0;
  for (const u of users.docs) {
    const ref = db.collection('entitlements').doc(u.id);
    if ((await ref.get()).exists) continue;
    await ref.set({
      plan: 'pro', trial: true, source: 'trial-backfill',
      until: admin.firestore.Timestamp.fromMillis(Date.now() + TRIAL_DAYS * DAY),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });
    added++;
  }
  console.log(`users: ${users.size} | trials added: ${added}`);
})().catch(e => { console.error('backfill failed:', e.message); process.exit(1); });
