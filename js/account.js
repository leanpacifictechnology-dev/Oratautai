/* Ora Tautai - accounts, SMS sign-in, plans, paywall, cloud sync, admin.
 * Uses Firebase (Auth + Firestore + Cloud Functions). If OT_CONFIG.firebase is null,
 * accounts are off and every feature is unlocked (OTA.enabled === false).
 */
window.OTA = (function () {
  'use strict';
  const CFG = window.OT_CONFIG || {};
  // Demo mode: ?demo=1 tries accounts with a simulated backend (no real texts or payments). ?demo=0 leaves it.
  const qs = new URLSearchParams(location.search);
  if (qs.get('demo') === '1') { try { sessionStorage.setItem('ot_demo', '1'); localStorage.setItem('__admin', '1'); } catch (e) { /* ignore */ } }
  if (qs.get('demo') === '0') { try { sessionStorage.removeItem('ot_demo'); ['__fbstore', '__user', '__admin', 'ot_welcomed'].forEach(k => localStorage.removeItem(k)); } catch (e) { /* ignore */ } }
  let demo = false; try { demo = sessionStorage.getItem('ot_demo') === '1'; } catch (e) { /* ignore */ }
  if (demo) CFG.firebase = { apiKey: 'demo', projectId: 'demo' };
  const enabled = demo || !!(CFG.firebase && CFG.firebase.apiKey && CFG.accounts !== false);
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const payOn = () => !!(CFG.payments && CFG.payments.enabled);
  const money = v => (CFG.currency === 'NZD' ? 'NZ$' : '$') + (Number.isInteger(v) ? v : v.toFixed(2));
  const listeners = [];
  const A = { ready: !enabled, user: null, profile: null, ent: null, admin: false, confirm: null, verifier: null };
  let auth = null, db = null, fns = null, entUnsub = null;

  // ------------------------------------------------------------ helpers
  function emit() { listeners.forEach(f => { try { f(A); } catch (e) { console.error(e); } }); renderAccount(); }
  function onChange(f) { listeners.push(f); }
  function loadScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  }
  const tsMs = t => t == null ? null : (typeof t.toMillis === 'function' ? t.toMillis() : (t.seconds ? t.seconds * 1000 : +t));

  /** Current plan: 'free' | 'pro' | 'charter'. */
  function plan() {
    if (!enabled) return 'charter';
    if (A.user && A.admin) return 'charter';
    if (!CFG.plansLive && !demo) return A.user ? 'charter' : 'free';
    const e = A.ent;
    if (!A.user || !e) return 'free';
    const until = tsMs(e.until);
    if (until && until > Date.now() && (e.plan === 'pro' || e.plan === 'charter')) return e.plan;
    return 'free';
  }
  const isPro = () => plan() !== 'free';
  const daysLeft = () => { const u = A.ent && tsMs(A.ent.until); return u ? Math.max(0, Math.ceil((u - Date.now()) / 86400000)) : 0; };
  const onTrial = () => !!(A.ent && A.ent.trial && isPro() && !A.admin);

  /** Returns true if allowed; otherwise opens the paywall and returns false. */
  function requirePro(feature) {
    if (isPro()) return true;
    showPaywall(feature);
    return false;
  }

  // Owner / default admin: matches a fingerprint of the verified email or the phone number
  async function sha256(t) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  async function isOwner(u) {
    const list = CFG.adminHashes || []; if (!list.length || !window.crypto || !crypto.subtle) return false;
    const ids = [];
    if (u.email && u.emailVerified) ids.push('email:' + u.email.toLowerCase());
    if (u.phoneNumber) ids.push('phone:' + u.phoneNumber);
    for (const id of ids) { if (list.includes(await sha256(id))) return true; }
    return false;
  }

  // ------------------------------------------------------------- start
  async function init() {
    if (!enabled) { emit(); return; }
    try {
      if (demo) {
        await loadScript('js/demo-firebase.js');
        const bar = document.createElement('div'); bar.className = 'demobar';
        bar.innerHTML = 'DEMO · test accounts · code <b>123456</b> <a href="?demo=0">Exit</a>';
        document.body.appendChild(bar); document.body.classList.add('demo');
        if (qs.get('demo')) history.replaceState(null, '', location.pathname);
      } else {
        for (const f of ['app', 'auth', 'firestore', 'functions']) await loadScript('vendor/firebase/firebase-' + f + '-compat.js');
      }
      firebase.initializeApp(CFG.firebase);
      auth = firebase.auth(); db = firebase.firestore();
      fns = firebase.app().functions(CFG.functionsRegion || 'us-central1');
      try { db.enablePersistence({ synchronizeTabs: true }).catch(() => { }); } catch (e) { /* ignore */ }
      auth.getRedirectResult().catch(() => { });
      auth.onAuthStateChanged(async u => {
        A.user = u; A.profile = null; A.ent = null; A.admin = false;
        if (entUnsub) { entUnsub(); entUnsub = null; }
        if (u) {
          try { const tok = await u.getIdTokenResult(); A.admin = !!tok.claims.admin; } catch (e) { /* ignore */ }
          if (!A.admin) A.admin = await isOwner(u);
          if (!A.admin) {
            try { const r = await fns.httpsCallable('checkAdmin')({}); if (r.data && r.data.admin) { await u.getIdToken(true); A.admin = true; } } catch (e) { /* offline */ }
          }
          try { const p = await db.collection('users').doc(u.uid).get(); A.profile = p.exists ? p.data() : null; } catch (e) { /* offline */ }
          entUnsub = db.collection('entitlements').doc(u.uid).onSnapshot(s => { A.ent = s.exists ? s.data() : null; emit(); }, () => emit());
          if (!A.profile) setTimeout(() => showProfileForm(), 300);
          else syncNow();
        }
        A.ready = true; emit();
        handleReturn();
      });
    } catch (e) {
      console.error('Accounts could not start', e);
      A.ready = true; A.error = 'Accounts are not available right now. You can keep using the app.'; emit();
    }
  }

  // ------------------------------------------------------- UI: sheet
  function sheet(html, bind, opts) {
    const el = $('sheet');
    el.innerHTML = `<div class="sheet-bg"></div><div class="sheet-card${opts && opts.wide ? ' wide' : ''}"><button class="sheet-x" aria-label="Close">×</button>${html}</div>`;
    el.classList.add('open');
    el.querySelector('.sheet-x').onclick = closeSheet;
    if (!(opts && opts.sticky)) el.querySelector('.sheet-bg').onclick = closeSheet;
    if (bind) bind(el);
  }
  function closeSheet() { const el = $('sheet'); el.classList.remove('open'); el.innerHTML = ''; }
  function toast(m, g) { if (window.OT_toast) window.OT_toast(m, g); }

  // ------------------------------------------------------ welcome screen
  function showWelcome() {
    if (!enabled) return;
    sheet(`<div class="welcome">
      <img src="icons/logo-stacked.png" alt="Ora Tautai" class="wlogo">
      <ul class="wlist">
        <li><b>Know when:</b> fishing score, bite times, tides & moon</li>
        <li><b>Know where:</b> leeward FADs and the wahoo wall on your map</li>
        <li><b>Stay on the fish:</b> GPS strike-zone alerts & catch log</li>
      </ul>
      <button class="btn google big" id="wGoogle"><svg class="gicon" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg> Continue with Google</button>
      <button class="btn alt big" id="wSign">Use my mobile number</button>
      <p class="muted small center">New accounts get ${CFG.trialDays} days of Pro free. No card needed.</p></div>`, el => {
      el.querySelector('#wGoogle').onclick = googleSignIn;
      el.querySelector('#wSign').onclick = () => showPhone('signup');
    }, { sticky: true });
  }

  // ------------------------------------------------- phone + SMS code
  const CODES = [['+682', 'Cook Islands'], ['+64', 'New Zealand'], ['+61', 'Australia'], ['+678', 'Vanuatu'], ['+689', 'French Polynesia'], ['+679', 'Fiji'], ['+685', 'Samoa'], ['+676', 'Tonga'], ['+1', 'USA / Canada'], ['+44', 'UK']];
  function showPhone(mode) {
    sheet(`<h2>${mode === 'signup' ? 'Create your account' : 'Log in'}</h2>
      <button class="btn google big" id="aGoogle"><svg class="gicon" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg> Continue with Google</button>
      <div class="or"><span>or use your mobile number</span></div>
      <p class="muted">We'll text a 6-digit code to your phone. No password needed.</p>
      ${mode === 'signup' ? `<label class="f">Full name</label><input type="text" id="aName" autocomplete="name">
      <label class="f">Email (for receipts)</label><input type="email" id="aEmail" autocomplete="email" inputmode="email">` : ''}
      <label class="f">Mobile number</label>
      <div class="phonerow"><select id="aCc">${CODES.map(([c, n]) => `<option value="${c}">${c} ${n}</option>`).join('')}</select>
      <input type="tel" id="aPhone" placeholder="e.g. 55 123" autocomplete="tel-national" inputmode="tel"></div>
      ${mode === 'signup' ? `<label class="check"><input type="checkbox" id="aTerms"> I agree to the <a href="legal/terms.html" target="_blank">Terms</a> and <a href="legal/privacy.html" target="_blank">Privacy Policy</a></label>
      <label class="check"><input type="checkbox" id="aNews" checked> Send me fishing tips and app news</label>` : ''}
      <div class="err" id="aErr"></div>
      
      <button class="btn big" id="aSend">Text me a code</button>
      ${mode === 'signup' ? '<button class="ghost" id="aSwitch">I already have an account</button>' : '<button class="ghost" id="aSwitch">Create a new account</button>'}`, el => {
      el.querySelector('#aSwitch').onclick = () => showPhone(mode === 'signup' ? 'login' : 'signup');
      el.querySelector('#aGoogle').onclick = googleSignIn;
      el.querySelector('#aSend').onclick = async () => {
        const err = el.querySelector('#aErr'); err.textContent = '';
        const raw = el.querySelector('#aPhone').value.replace(/[^\d]/g, '').replace(/^0+/, '');
        const phone = el.querySelector('#aCc').value + raw;
        let reg = null;
        if (mode === 'signup') {
          reg = { name: el.querySelector('#aName').value.trim(), email: el.querySelector('#aEmail').value.trim(), marketing: el.querySelector('#aNews').checked };
          if (reg.name.length < 2) { err.textContent = 'Please enter your name.'; return; }
          if (!/^\S+@\S+\.\S+$/.test(reg.email)) { err.textContent = 'Please enter a valid email.'; return; }
          if (!el.querySelector('#aTerms').checked) { err.textContent = 'Please accept the Terms and Privacy Policy.'; return; }
        }
        if (raw.length < 5) { err.textContent = 'Please enter your mobile number.'; return; }
        const btn = el.querySelector('#aSend'); btn.disabled = true; btn.textContent = 'Sending…';
        try {
          A.confirm = await auth.signInWithPhoneNumber(phone, freshVerifier());
          A.pendingReg = reg; A.pendingPhone = phone;
          showCode(phone);
        } catch (e) {
          btn.disabled = false; btn.textContent = 'Text me a code';
          err.textContent = friendlyAuthError(e);
        }
      };
    }, { sticky: true });
  }
  // A brand-new invisible security check (reCAPTCHA) for every attempt: Google refuses to reuse one,
  // which caused "reCAPTCHA has already been rendered in this element" on a second try.
  let rcN = 0;
  function freshVerifier() {
    if (A.verifier) { try { A.verifier.clear(); } catch (e) { /* ignore */ } A.verifier = null; }
    document.querySelectorAll('.rc-host').forEach(n => n.remove());
    const host = document.createElement('div');
    host.className = 'rc-host'; host.id = 'rc-' + (++rcN);
    document.body.appendChild(host);
    A.verifier = new firebase.auth.RecaptchaVerifier(host.id, { size: 'invisible' });
    return A.verifier;
  }
  function friendlyAuthError(e) {
    const c = (e && e.code) || '';
    if (c.includes('captcha-check-failed') || c.includes('invalid-app-credential')) return 'The security check failed. Please reload the page and try again. (' + c + ')';
    if (c.includes('operation-not-allowed')) return 'Text-code sign-in is not available for this number\'s country yet. (' + c + ')';
    if (c.includes('billing-not-enabled')) return 'Text codes are not switched on yet. Please sign in with Google for now. (' + c + ')';
    if (c.includes('invalid-phone')) return 'That phone number doesn\'t look right. Check the country code and number.';
    if (c.includes('too-many-requests')) return 'Too many attempts. Please wait a few minutes and try again.';
    if (c.includes('invalid-verification-code')) return 'That code is not right. Check the text and try again.';
    if (c.includes('code-expired')) return 'That code has expired. Tap "Send a new code".';
    if (c.includes('network')) return 'No internet connection. Please try again with signal.';
    if (c.includes('quota')) return 'We can\'t send texts right now. Please try again later.';
    return 'Something went wrong (' + (c || e.message || 'error') + '). Please try again.';
  }
  function showCode(phone) {
    sheet(`<h2>Enter your code</h2><p class="muted">We sent a 6-digit code to <b>${esc(phone)}</b>.</p>
      <input type="text" id="cCode" class="codein" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="••••••">
      <div class="err" id="cErr"></div>
      <button class="btn big" id="cOk">Verify</button>
      <button class="ghost" id="cBack">Wrong number? Go back</button>`, el => {
      const inp = el.querySelector('#cCode'); setTimeout(() => inp.focus(), 100);
      const go = async () => {
        const code = inp.value.replace(/\D/g, '');
        if (code.length !== 6) { el.querySelector('#cErr').textContent = 'The code has 6 digits.'; return; }
        const b = el.querySelector('#cOk'); b.disabled = true; b.textContent = 'Checking…';
        try {
          const cred = await A.confirm.confirm(code);
          const u = cred.user;
          const ref = db.collection('users').doc(u.uid);
          const snap = await ref.get();
          if (!snap.exists && A.pendingReg) {
            await ref.set(Object.assign({ phone: u.phoneNumber, createdAt: firebase.firestore.FieldValue.serverTimestamp(), regionId: 'rarotonga' }, A.pendingReg));
            A.profile = (await ref.get()).data();
            closeSheet(); toast(CFG.plansLive || demo ? 'Welcome to Ora Tautai! Your ' + CFG.trialDays + '-day Pro trial has started.' : 'Welcome to Ora Tautai!', true);
          } else if (!snap.exists) {
            showProfileForm();
          } else { A.profile = snap.data(); closeSheet(); toast('Logged in', true); }
          try { localStorage.setItem('ot_welcomed', '1'); } catch (e) { /* ignore */ }
          emit(); syncNow();
        } catch (e) { b.disabled = false; b.textContent = 'Verify'; el.querySelector('#cErr').textContent = friendlyAuthError(e); }
      };
      el.querySelector('#cOk').onclick = go;
      inp.addEventListener('input', () => { if (inp.value.replace(/\D/g, '').length === 6) go(); });
      el.querySelector('#cBack').onclick = () => showPhone(A.pendingReg ? 'signup' : 'login');
    }, { sticky: true });
  }
  async function googleSignIn() {
    try {
      const prov = new firebase.auth.GoogleAuthProvider();
      prov.setCustomParameters({ prompt: 'select_account' });
      let cred;
      try { cred = await auth.signInWithPopup(prov); }
      catch (e) {
        if ((e.code || '').includes('popup-blocked') || (e.code || '').includes('operation-not-supported')) { await auth.signInWithRedirect(prov); return; }
        throw e;
      }
      const u = cred.user, snap = await db.collection('users').doc(u.uid).get();
      try { localStorage.setItem('ot_welcomed', '1'); } catch (e) { /* ignore */ }
      if (snap.exists) { A.profile = snap.data(); closeSheet(); toast('Logged in', true); emit(); syncNow(); }
      else showProfileForm();
    } catch (e) {
      if ((e.code || '').includes('popup-closed')) return;
      toast(friendlyAuthError(e));
    }
  }

  /** New accounts (Google, or phone with no profile): name, email, terms, and a one-time SMS check of the mobile. */
  function showProfileForm() {
    if (!A.user || A.profile) return;
    const u = A.user, needPhone = !u.phoneNumber;
    sheet(`<h2>Finish your account</h2><p class="muted">${needPhone ? 'Confirm your mobile number with a text code. It keeps your account safe and lets you log in by text too.' : 'Just two details and you\'re set.'}</p>
      <label class="f">Full name</label><input type="text" id="pName" autocomplete="name" value="${esc(u.displayName || '')}">
      <label class="f">Email (for receipts)</label><input type="email" id="pEmail" autocomplete="email" value="${esc(u.email || '')}">
      ${needPhone ? `<label class="f">Mobile number</label>
      <div class="phonerow"><select id="pCc">${CODES.map(([c, n]) => `<option value="${c}">${c} ${n}</option>`).join('')}</select>
      <input type="tel" id="pPhone" placeholder="e.g. 55 123" autocomplete="tel-national" inputmode="tel"></div>
      <div id="pCodeRow" class="hidden"><label class="f">6-digit code we texted you</label><input type="text" id="pCode" class="codein" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>` : ''}
      <label class="check"><input type="checkbox" id="pTerms"> I agree to the <a href="legal/terms.html" target="_blank">Terms</a> and <a href="legal/privacy.html" target="_blank">Privacy Policy</a></label>
      <label class="check"><input type="checkbox" id="pNews" checked> Send me fishing tips and app news</label>
      <div class="err" id="pErr"></div>
      <button class="btn big" id="pOk">${needPhone ? 'Text me a code' : 'Save'}</button>
      <button class="ghost" id="pCancel">Cancel and log out</button>`, el => {
      const err = el.querySelector('#pErr'), btn = el.querySelector('#pOk');
      let stage = needPhone ? 'phone' : 'save', confirmRes = null;
      el.querySelector('#pCancel').onclick = async () => { closeSheet(); await auth.signOut(); };
      const save = async () => {
        const name = el.querySelector('#pName').value.trim(), email = el.querySelector('#pEmail').value.trim();
        const ref = db.collection('users').doc(A.user.uid);
        await ref.set({ name, email, marketing: el.querySelector('#pNews').checked, phone: A.user.phoneNumber || null,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(), regionId: 'rarotonga' });
        A.profile = (await ref.get()).data(); closeSheet(); emit(); syncNow();
        toast(CFG.plansLive || demo ? 'Welcome to Ora Tautai! Your ' + CFG.trialDays + '-day Pro trial has started.' : 'Welcome to Ora Tautai!', true);
      };
      btn.onclick = async () => {
        err.textContent = '';
        const name = el.querySelector('#pName').value.trim(), email = el.querySelector('#pEmail').value.trim();
        if (name.length < 2 || !/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Please enter your name and a valid email.'; return; }
        if (!el.querySelector('#pTerms').checked) { err.textContent = 'Please accept the Terms and Privacy Policy.'; return; }
        btn.disabled = true;
        try {
          if (stage === 'phone') {
            const raw = el.querySelector('#pPhone').value.replace(/[^\d]/g, '').replace(/^0+/, '');
            if (raw.length < 5) { err.textContent = 'Please enter your mobile number.'; btn.disabled = false; return; }
            btn.textContent = 'Sending…';
            confirmRes = await A.user.linkWithPhoneNumber(el.querySelector('#pCc').value + raw, freshVerifier());
            el.querySelector('#pCodeRow').classList.remove('hidden'); el.querySelector('#pCode').focus();
            stage = 'code'; btn.textContent = 'Verify and finish';
          } else if (stage === 'code') {
            const code = el.querySelector('#pCode').value.replace(/\D/g, '');
            if (code.length !== 6) { err.textContent = 'The code has 6 digits.'; btn.disabled = false; return; }
            btn.textContent = 'Checking…';
            await confirmRes.confirm(code);
            await A.user.reload(); A.user = auth.currentUser;
            await save();
          } else { await save(); }
        } catch (e) {
          const c = e.code || '';
          if (c.includes('billing-not-enabled') || c.includes('quota-exceeded')) {
            // text codes not available yet (Firebase billing off): let Google users finish now and add the mobile later
            err.textContent = 'Text codes aren\'t switched on yet. You can finish now without verifying your mobile and add it later.';
            stage = 'save';
          } else {
            err.textContent = c.includes('credential-already-in-use') || c.includes('provider-already-linked')
              ? 'That number is already used by another Ora Tautai account. Log in with your number instead, or use a different number.'
              : friendlyAuthError(e);
          }
          btn.textContent = stage === 'phone' ? 'Text me a code' : stage === 'code' ? 'Verify and finish' : 'Finish without mobile for now';
        }
        btn.disabled = false;
      };
    }, { sticky: true });
  }

  // -------------------------------------------------------- manage account
  function signInMethods() {
    const ids = ((A.user && A.user.providerData) || []).map(x => x && x.providerId);
    const out = [];
    if (ids.includes('google.com')) out.push('Google');
    if (ids.includes('phone') || (A.user && A.user.phoneNumber)) out.push('Mobile text code');
    return out;
  }

  /** Edit name, email and news preference. */
  function showEditDetails() {
    const p = A.profile || {};
    sheet(`<h2>Edit your details</h2>
      <label class="f">Full name</label><input type="text" id="eName" autocomplete="name" value="${esc(p.name || A.user.displayName || '')}">
      <label class="f">Email (for receipts)</label><input type="email" id="eEmail" autocomplete="email" value="${esc(p.email || A.user.email || '')}">
      <label class="check"><input type="checkbox" id="eNews" ${p.marketing === false ? '' : 'checked'}> Send me fishing tips and app news</label>
      <div class="err" id="eErr"></div>
      <div class="dlgacts"><button class="btn alt" id="eNo">Cancel</button><button class="btn" id="eOk">Save</button></div>`, el => {
      el.querySelector('#eNo').onclick = closeSheet;
      el.querySelector('#eOk').onclick = async () => {
        const err = el.querySelector('#eErr'), name = el.querySelector('#eName').value.trim(), email = el.querySelector('#eEmail').value.trim();
        if (name.length < 2 || name.length > 99) { err.textContent = 'Please enter your name.'; return; }
        if (!/^\S+@\S+\.\S+$/.test(email)) { err.textContent = 'Please enter a valid email.'; return; }
        try {
          const ref = db.collection('users').doc(A.user.uid);
          await ref.set({ name, email, marketing: el.querySelector('#eNews').checked, phone: A.user.phoneNumber || null,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true });
          A.profile = (await ref.get()).data(); closeSheet(); emit(); toast('Details saved', true);
        } catch (e) { err.textContent = 'Could not save. Check your connection and try again.'; }
      };
    });
  }

  /** Add a mobile (link) or change it (update), always confirmed by a text code. */
  function showMobile() {
    const has = !!A.user.phoneNumber;
    sheet(`<h2>${has ? 'Change your mobile' : 'Add your mobile'}</h2>
      <p class="muted">${has ? 'Your current number is <b>' + esc(A.user.phoneNumber) + '</b>. ' : ''}We'll text a 6-digit code to confirm the ${has ? 'new ' : ''}number. You can then log in with it too.</p>
      <label class="f">${has ? 'New mobile number' : 'Mobile number'}</label>
      <div class="phonerow"><select id="mCc">${CODES.map(([c, n]) => `<option value="${c}">${c} ${n}</option>`).join('')}</select>
      <input type="tel" id="mPhone" placeholder="e.g. 55 123" autocomplete="tel-national" inputmode="tel"></div>
      <div id="mCodeRow" class="hidden"><label class="f">6-digit code we texted you</label><input type="text" id="mCode" class="codein" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
      <div class="err" id="mErr"></div>
      <button class="btn big" id="mOk">Text me a code</button>
      <button class="ghost" id="mNo">Cancel</button>`, el => {
      const err = el.querySelector('#mErr'), btn = el.querySelector('#mOk');
      let stage = 'phone', number = '', confirmFn = null;
      el.querySelector('#mNo').onclick = closeSheet;
      btn.onclick = async () => {
        err.textContent = ''; btn.disabled = true;
        try {
          if (stage === 'phone') {
            const raw = el.querySelector('#mPhone').value.replace(/[^\d]/g, '').replace(/^0+/, '');
            if (raw.length < 5) { err.textContent = 'Please enter your mobile number.'; btn.disabled = false; return; }
            number = el.querySelector('#mCc').value + raw;
            if (has && number === A.user.phoneNumber) { err.textContent = 'That is already your number.'; btn.disabled = false; return; }
            btn.textContent = 'Sending…';
            if (has) {
              const provider = new firebase.auth.PhoneAuthProvider(auth);
              const vid = await provider.verifyPhoneNumber(number, freshVerifier());
              confirmFn = code => A.user.updatePhoneNumber(firebase.auth.PhoneAuthProvider.credential(vid, code));
            } else {
              const res = await A.user.linkWithPhoneNumber(number, freshVerifier());
              confirmFn = code => res.confirm(code);
            }
            el.querySelector('#mCodeRow').classList.remove('hidden'); el.querySelector('#mCode').focus();
            stage = 'code'; btn.textContent = 'Verify';
          } else {
            const code = el.querySelector('#mCode').value.replace(/\D/g, '');
            if (code.length !== 6) { err.textContent = 'The code has 6 digits.'; btn.disabled = false; return; }
            btn.textContent = 'Checking…';
            await confirmFn(code);
            await A.user.reload(); A.user = auth.currentUser;
            try { await db.collection('users').doc(A.user.uid).set({ phone: A.user.phoneNumber || null, updatedAt: firebase.firestore.FieldValue.serverTimestamp() }, { merge: true }); } catch (e) { /* profile copy only */ }
            if (A.profile) A.profile.phone = A.user.phoneNumber;
            closeSheet(); emit(); toast('Mobile verified: ' + A.user.phoneNumber, true);
            return;
          }
        } catch (e) {
          const c = e.code || '';
          err.textContent = c.includes('credential-already-in-use') || c.includes('provider-already-linked') || c.includes('account-exists')
            ? 'That number is already used by another Ora Tautai account.'
            : c.includes('requires-recent-login')
              ? 'For your security, please log out and log in again, then change your number.'
              : friendlyAuthError(e);
          btn.textContent = stage === 'phone' ? 'Text me a code' : 'Verify';
        }
        btn.disabled = false;
      };
    });
  }

  // -------------------------------------------------------- paywall
  function showPaywall(feature, period) {
    period = period || 'monthly';
    const plans = CFG.plans || [];
    sheet(`<div class="paywall"><img src="icons/icon-192.png" class="pwicon" alt="">
      <h2>${feature ? esc(feature) + ' is a Pro feature' : 'Choose your plan'}</h2>
      <p class="muted">Fish smarter with the full forecast, map plan and strike-zone alerts.</p>
      <div class="period"><button data-p="monthly" class="${period === 'monthly' ? 'on' : ''}">Monthly</button><button data-p="yearly" class="${period === 'yearly' ? 'on' : ''}">Yearly <small>save ~17%</small></button></div>
      <div class="plans">${plans.map(p => {
        const price = p[period];
        const cur = plan() === p.id;
        return `<div class="plan${p.popular ? ' pop' : ''}${cur ? ' cur' : ''}">${p.popular ? '<span class="tag">Most popular</span>' : ''}
          <h3>${esc(p.name)}</h3><div class="price">${price ? money(price) : 'Free'}<small>${price ? (period === 'monthly' ? ' / month' : ' / year') : ''}</small></div>
          <ul>${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
          ${p.id === 'free' ? '' : cur ? '<button class="btn alt" disabled>Current plan</button>'
            : !A.user ? `<button class="btn" data-buy="${p.id}">Start free trial</button>`
            : payOn() ? `<button class="btn" data-buy="${p.id}">Choose ${esc(p.name)}</button>`
            : '<button class="btn alt" disabled>Coming soon</button>'}</div>`;
      }).join('')}</div>
      <p class="muted small center">${payOn() ? 'Prices in NZD, including any taxes. Plans are paid in advance for the month or year and don\'t renew without your OK. Cancel anytime.'
        : 'Online payments are coming soon. New accounts get ' + CFG.trialDays + ' days of Pro free, and we\'ll let you know as soon as you can subscribe.'}</p></div>`, el => {
      el.querySelectorAll('.period button').forEach(b => b.onclick = () => showPaywall(feature, b.dataset.p));
      el.querySelectorAll('[data-buy]').forEach(b => b.onclick = () => {
        if (!A.user) { showPhone('signup'); return; }
        checkout(b.dataset.buy, period);
      });
    }, { wide: true });
  }

  async function checkout(planId, period) {
    sheet('<h2>Preparing payment…</h2><p class="muted">One moment.</p>');
    try {
      const r = await fns.httpsCallable('createCheckout')({ plan: planId, period, returnUrl: location.origin + location.pathname });
      const d = r.data || {};
      if (d.url) { location.href = d.url; return; }
      showBankTransfer(d);
    } catch (e) {
      sheet(`<h2>Payment not available</h2><p>${esc(e.message || 'Please try again later.')}</p><button class="btn" id="bx">OK</button>`, el => { el.querySelector('#bx').onclick = closeSheet; });
    }
  }
  function showBankTransfer(d) {
    const b = CFG.bankTransfer || {};
    sheet(`<h2>Pay by bank transfer</h2>
      <p>Card payments are being set up. For now, please pay by bank transfer and we'll switch your plan on within 24 hours.</p>
      <div class="kv2"><span>Plan</span><b>${esc(d.planName || '')} (${esc(d.period || '')})</b>
      <span>Amount</span><b>${d.amount != null ? money(d.amount) : ''}</b>
      <span>Bank</span><b>${esc(b.bank)}</b><span>Account name</span><b>${esc(b.accountName)}</b>
      <span>Account number</span><b>${esc(b.accountNumber)}</b><span>Reference</span><b class="ref">${esc(d.reference || '')}</b></div>
      <p class="muted small">${esc(b.note || '')}</p>
      <button class="btn big" id="bOk">Done, I've paid</button>`, el => { el.querySelector('#bOk').onclick = () => { closeSheet(); toast('Thanks! We\'ll confirm your payment soon.', true); }; });
  }
  function handleReturn() {
    const q = new URLSearchParams(location.search);
    if (!q.get('payment')) return;
    history.replaceState(null, '', location.pathname);
    if (q.get('payment') === 'success') toast('Payment received. Your plan will update in a moment.', true);
    else toast('Payment was not completed.');
  }

  // ---------------------------------------------------- account screen
  function renderAccount() {
    const btn = $('acctBtn');
    if (btn) {
      btn.classList.toggle('hidden', !enabled);
      btn.innerHTML = A.user ? `<span class="avatar">${esc(((A.profile && A.profile.name) || 'U').trim().charAt(0).toUpperCase())}</span>` : 'Log in';
      btn.classList.toggle('pro', isPro() && !!A.user);
    }
    const el = $('acctView'); if (!el || !el.offsetParent) return;
    if (!enabled) { el.innerHTML = '<div class="card"><p>Accounts are not switched on yet.</p></div>'; return; }
    if (!A.user) {
      el.innerHTML = `<div class="card center"><img src="icons/logo-stacked.png" class="wlogo" alt=""><p>Create a free account to back up your marks and catches and try Pro free for ${CFG.trialDays} days.</p>
        <button class="btn google big" id="xGoogle"><svg class="gicon" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg> Continue with Google</button><button class="btn alt big" id="xSign">Use my mobile number</button><button class="ghost" id="xLog">Log in with a text code</button></div>${plansCard()}`;
      $('xGoogle').onclick = googleSignIn; $('xSign').onclick = () => showPhone('signup'); $('xLog').onclick = () => showPhone('login');
      bindPlansCard(); return;
    }
    const p = A.profile || {}, pl = plan(), name = (CFG.plans.find(x => x.id === pl) || {}).name || 'Free';
    el.innerHTML = `<div class="card acct-head"><span class="avatar big">${esc((p.name || 'U').charAt(0).toUpperCase())}</span>
      <div><h2>${esc(p.name || 'Your account')}</h2><p class="muted">${esc(A.user.phoneNumber || '')}${p.email ? ' · ' + esc(p.email) : ''}</p></div></div>
      <div class="card"><h2>Your details</h2>
        <div class="drow"><span class="dl">Name</span><span>${esc(p.name || '–')}</span></div>
        <div class="drow"><span class="dl">Email</span><span>${esc(p.email || '–')}</span></div>
        <div class="drow"><span class="dl">Mobile</span><span>${A.user.phoneNumber ? esc(A.user.phoneNumber) + ' <span class="vbadge">Verified</span>' : '<span class="muted">Not added</span>'}</span></div>
        <div class="drow"><span class="dl">Sign-in</span><span>${esc(signInMethods().join(' + ') || '–')}</span></div>
        <div class="dacts"><button class="btn alt" id="xEdit">Edit details</button>
        <button class="btn alt" id="xMob">${A.user.phoneNumber ? 'Change mobile' : 'Add and verify mobile'}</button></div></div>
      <div class="card"><h2>Your plan</h2><div class="planrow"><span class="badge ${pl}">${esc(name)}${onTrial() ? ' trial' : ''}</span>
      ${A.admin ? '<span>Admin · full access, never expires</span>' : pl !== 'free' ? `<span>${onTrial() ? 'Trial ends' : 'Paid until'} ${new Date(tsMs(A.ent.until)).toLocaleDateString()} (${daysLeft()} days)</span>` : '<span class="muted">Today\'s conditions only</span>'}</div>
      ${A.admin ? '' : `<button class="btn big" id="xUp">${!payOn() ? 'See plans' : pl === 'free' ? 'Upgrade to Pro' : onTrial() ? 'Keep Pro after the trial' : 'Renew or change plan'}</button>
      ${!payOn() ? '<p class="muted small">Online payments are coming soon.</p>' : ''}`}</div>
      <div class="card"><h2>Cloud backup</h2><p class="muted small">${isPro() ? 'Your FADs, marks and catches are backed up to your account and restored on a new phone.' : 'Pro backs up your FADs, marks and catches to your account.'}</p>
      ${isPro() ? '<button class="btn alt" id="xSync">Sync now</button>' : ''}</div>
      ${A.admin ? '<div class="card"><h2>Admin</h2><button class="btn" id="xAdmin">Open admin panel</button></div>' : ''}
      <div class="card"><h2>Help</h2><p class="small">Questions or problems? Email <b>${esc(CFG.support.email)}</b>${CFG.support.phone ? ' or call <b>' + esc(CFG.support.phone) + '</b>' : ''}.</p>
      <p class="small"><a href="legal/terms.html" target="_blank">Terms of use</a> · <a href="legal/privacy.html" target="_blank">Privacy policy</a></p></div>
      <div class="card"><button class="btn alt" id="xOut">Log out</button> <button class="ghost danger" id="xDel">Delete my account</button></div>`;
    $('xEdit').onclick = showEditDetails;
    $('xMob').onclick = showMobile;
    if ($('xUp')) $('xUp').onclick = () => showPaywall();
    if ($('xSync')) $('xSync').onclick = () => syncNow(true);
    if ($('xAdmin')) $('xAdmin').onclick = showAdmin;
    $('xOut').onclick = async () => { await auth.signOut(); toast('Logged out'); };
    $('xDel').onclick = () => sheet(`<h2>Delete your account?</h2><p>This removes your profile, plan and cloud backup for good. Data on this phone stays until you clear it.</p>
      <div class="dlgacts"><button class="btn alt" id="dNo">Cancel</button><button class="btn red" id="dYes">Delete for good</button></div>`, s => {
      s.querySelector('#dNo').onclick = closeSheet;
      s.querySelector('#dYes').onclick = async () => {
        try { await fns.httpsCallable('deleteMyAccount')({}); await auth.signOut(); closeSheet(); toast('Your account was deleted'); }
        catch (e) { toast('Could not delete: ' + (e.message || e)); }
      };
    });
  }
  function plansCard() {
    return `<div class="card"><h2>Plans</h2>${CFG.plans.map(p => `<div class="mrow"><div><b>${esc(p.name)}</b><br><span class="muted small">${esc(p.features.slice(1, 3).join(' · ') || p.features[0])}</span></div><b>${p.monthly ? money(p.monthly) + '/mo' : 'Free'}</b></div>`).join('')}
      <button class="btn alt" id="xPlans">Compare plans</button></div>`;
  }
  function bindPlansCard() { const b = $('xPlans'); if (b) b.onclick = () => showPaywall(); }

  // --------------------------------------------------------- cloud sync
  let syncing = false;
  async function syncNow(loud) {
    if (!enabled || !A.user || !isPro() || syncing || !window.OT_data) return;
    syncing = true;
    try {
      const D = window.OT_data, base = db.collection('users').doc(A.user.uid);
      for (const kind of ['marks', 'catches']) {
        const local = D.get(kind), remote = await base.collection(kind).get();
        const rIds = new Set(); const fromCloud = [];
        remote.forEach(doc => { rIds.add(doc.id); if (!doc.data().deleted) fromCloud.push(doc.data()); });
        const deleted = new Set(); remote.forEach(doc => { if (doc.data().deleted) deleted.add(doc.id); });
        const batch = db.batch(); let n = 0;
        local.forEach(item => { if (!rIds.has(item.id)) { batch.set(base.collection(kind).doc(item.id), clean(item)); n++; } });
        if (n) await batch.commit();
        const lIds = new Set(local.map(x => x.id));
        const merged = local.filter(x => !deleted.has(x.id)).concat(fromCloud.filter(x => !lIds.has(x.id)));
        if (merged.length !== local.length || merged.some((x, i) => x !== local[i])) D.set(kind, merged);
      }
      if (loud) toast('Backed up to your account', true);
    } catch (e) { if (loud) toast('Sync failed: ' + (e.message || e)); }
    syncing = false;
  }
  const clean = o => JSON.parse(JSON.stringify(o));
  /** Called by the app whenever a mark or catch is saved or deleted. */
  function pushItem(kind, item, del) {
    if (!enabled || !A.user || !isPro()) return;
    const ref = db.collection('users').doc(A.user.uid).collection(kind).doc(item.id);
    (del ? ref.set({ id: item.id, deleted: true }) : ref.set(clean(item))).catch(() => { });
  }

  // -------------------------------------------------------------- admin
  async function showAdmin() {
    sheet('<h2>Admin</h2><p class="muted">Loading…</p>', null, { wide: true });
    try {
      const [users, ents, pays] = await Promise.all([
        db.collection('users').orderBy('createdAt', 'desc').limit(200).get(),
        db.collection('entitlements').get(),
        db.collection('payments').where('status', '==', 'pending').limit(100).get()
      ]);
      const E = {}; ents.forEach(d => { E[d.id] = d.data(); });
      const rows = []; users.forEach(d => rows.push(Object.assign({ uid: d.id }, d.data())));
      const pend = []; pays.forEach(d => pend.push(Object.assign({ id: d.id }, d.data())));
      const now = Date.now();
      const active = rows.filter(u => E[u.uid] && tsMs(E[u.uid].until) > now && !E[u.uid].trial).length;
      const trials = rows.filter(u => E[u.uid] && tsMs(E[u.uid].until) > now && E[u.uid].trial).length;
      sheet(`<h2>Admin</h2>
        <div class="stats"><div><b>${rows.length}</b><span>users</span></div><div><b>${active}</b><span>paying</span></div><div><b>${trials}</b><span>on trial</span></div><div><b>${pend.length}</b><span>pending payments</span></div></div>
        ${!payOn() && !pend.length ? '' : '<h3>Pending bank transfers</h3>'}${(!payOn() && !pend.length) ? '' : pend.length ? pend.map(p => `<div class="mrow"><div><b>${esc(p.reference)}</b> · ${esc(p.planName)} ${esc(p.period)} · ${money(p.amount)}<br><span class="muted small">${esc(p.name || '')} ${esc(p.phone || '')}</span></div><button class="btn" data-pay="${p.id}">Mark paid</button></div>`).join('') : '<p class="muted">None</p>'}
        <h3>Users</h3><input type="text" id="adQ" placeholder="Search name, phone or email">
        <div id="adList"></div>`, el => {
        const draw = q => {
          q = (q || '').toLowerCase();
          el.querySelector('#adList').innerHTML = rows.filter(u => !q || [u.name, u.phone, u.email].join(' ').toLowerCase().includes(q)).map(u => {
            const e = E[u.uid], live = e && tsMs(e.until) > now;
            return `<div class="mrow"><div><b>${esc(u.name || '–')}</b> <span class="badge ${live ? e.plan : 'free'}">${live ? esc(e.plan) + (e.trial ? ' trial' : '') : 'free'}</span><br>
              <span class="muted small">${esc(u.phone || '')} · ${esc(u.email || '')}${live ? ' · until ' + new Date(tsMs(e.until)).toLocaleDateString() : ''}</span></div>
              <select data-uid="${u.uid}"><option value="">Change…</option><option value="pro:1">+1 month Pro</option><option value="pro:12">+1 year Pro</option><option value="charter:1">+1 month Charter</option><option value="charter:12">+1 year Charter</option><option value="free:0">Set Free</option></select></div>`;
          }).join('') || '<p class="muted">No users</p>';
          el.querySelectorAll('select[data-uid]').forEach(s => s.onchange = async () => {
            if (!s.value) return;
            const [pl, m] = s.value.split(':');
            try { await fns.httpsCallable('adminSetPlan')({ uid: s.dataset.uid, plan: pl, months: +m }); toast('Plan updated', true); showAdmin(); }
            catch (e) { toast(/internal|not-found|unavailable/i.test(e.code || e.message) ? 'Changing plans works once the payment backend is deployed.' : 'Failed: ' + e.message); }
          });
        };
        draw('');
        el.querySelector('#adQ').oninput = e => draw(e.target.value);
        el.querySelectorAll('[data-pay]').forEach(b => b.onclick = async () => {
          b.disabled = true;
          try { await fns.httpsCallable('adminConfirmPayment')({ paymentId: b.dataset.pay }); toast('Payment confirmed and plan switched on', true); showAdmin(); }
          catch (e) { b.disabled = false; toast('Failed: ' + e.message); }
        });
      }, { wide: true });
    } catch (e) { sheet(`<h2>Admin</h2><p>Could not load: ${esc(e.message)}</p>`); }
  }

  return {
    enabled, init, onChange, googleSignIn, state: () => A, showProfile: () => showProfileForm(), logout: () => auth && auth.signOut(), plan, isPro, requirePro, showPaywall, showWelcome, showPhone, renderAccount, syncNow, pushItem, daysLeft, onTrial,
    get state() { return A; }
  };
})();
