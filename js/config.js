/* Ora Tautai - business settings. Edit this file to change prices, bank details or Firebase. */
window.OT_CONFIG = {
  // Paste the Firebase web config here (Firebase console → Project settings → Your apps → Web app).
  // While this is null the app runs with everything unlocked and no accounts (as before).
  // Firebase project oro-tautai (these web values are public by design)
  firebase: {
    apiKey: 'AIzaSyC3Q0FCWZIYBfgc8KFLeFpedDzhyOjO0hY',
    authDomain: 'oro-tautai.firebaseapp.com',
    projectId: 'oro-tautai',
    storageBucket: 'oro-tautai.firebasestorage.app',
    messagingSenderId: '205132999425',
    appId: '1:205132999425:web:067f4bc36a778b204c8900'
  },
  // Accounts ON: the app is locked behind sign-in (splash page only for visitors).
  accounts: true,
  // Pro/Free limits switch on once the Cloud Functions backend (trials, plans) is deployed.
  // Until then every signed-in user has full access.
  plansLive: true,
  // Default administrators (owner): SHA-256 of "email:<address>" or "phone:<+number>".
  // Stored as fingerprints so the owner's email and mobile are not in the public code.
  // Admins always have every feature.
  adminHashes: [
    '626eb7491f6ca9e5f819fc26975106aec886048b886c678c71684d2e07b95d9c', // owner email
    '9d3e94d736f92f752a7bb4eadd804fc9cb1d968e6b8933b2f91dccfa243f79b1', // business email
    '876eaab2fbc4d8c755085fe158b9bb8846a300d47b3d75f6ddfb91035484a9c0'  // owner mobile
  ],
  functionsRegion: 'australia-southeast1',

  // Payments are OFF until the Bank of the Cook Islands online payment application is complete.
  // Set enabled: true to show the buy buttons again (bank transfer, then BCI card payments).
  payments: { enabled: false },

  currency: 'NZD',
  trialDays: 14,
  plans: [
    {
      id: 'free', name: 'Free', monthly: 0, yearly: 0,
      features: ['Today\'s conditions & fishing score', 'Tide & fish activity chart', 'Live GPS, speed & depth', 'Catch log on this phone']
    },
    {
      id: 'pro', name: 'Pro', monthly: 9.99, yearly: 99, popular: true,
      features: ['Everything in Free', '5-day forecast + past 5 days', 'Map plan: green troll zone & ranked FADs', 'Troll lines on current edges & temperature breaks', 'Water temperature & current layers', '⚡ One-tap STRIKE marks', '🧭 Go to & 📏 Measure', 'Conditions report for every catch', 'Catch insights: what your fish had in common', 'Strike-zone alerts (vibrate + beep)', 'Cloud backup of marks & catches']
    },
    {
      id: 'charter', name: 'Charter', monthly: 29.99, yearly: 299,
      features: ['Everything in Pro', 'For skippers & charter operators', 'Up to 5 crew phones (coming soon)', 'Priority support']
    }
  ],

  // Shown when card payments are not switched on yet, or as an alternative.
  bankTransfer: {
    enabled: true,
    bank: 'Bank of the Cook Islands',
    accountName: 'Lean Fibertech Ltd',
    accountNumber: 'XXXX-XXXXXX-XX',   // <-- fill in
    note: 'Use the reference below so we can match your payment. Your plan is switched on within 24 hours.'
  },

  support: { email: 'support@leanfibertech.com', phone: '+682 XX XXX' },  // <-- check
  company: 'Lean Fibertech Ltd, Rarotonga, Cook Islands'
};
