// Minimal in-memory Firebase compat mock for UI testing.
(function(){
  if (window.firebase && window.firebase.__mock) return;
  const store = JSON.parse(localStorage.getItem('__fbstore')||'{}');
  const save=()=>localStorage.setItem('__fbstore',JSON.stringify(store));
  const subs=[]; let cur=null; const authSubs=[];
  const ts = ms => ({toMillis:()=>ms, seconds: ms/1000});
  function docApi(path){ return {
    id: path.split('/').pop(),
    get: async()=>({exists: path in store, data:()=>revive(store[path]), id: path.split('/').pop()}),
    set: async(d,o)=>{ store[path]= Object.assign(o&&o.merge?(store[path]||{}):{}, JSON.parse(JSON.stringify(d,(k,v)=>v&&v.__sv?Date.now():v))); save();
      if (path.startsWith('users/') && path.split('/').length===2 && !store['entitlements/'+path.split('/')[1]]) { store['entitlements/'+path.split('/')[1]]={plan:'pro',trial:true,until:Date.now()+14*864e5}; save(); }
      fire(); },
    delete: async()=>{ delete store[path]; save(); fire(); },
    onSnapshot:(cb)=>{ const f=()=>cb({exists: path in store, data:()=>revive(store[path])}); subs.push(f); f(); return ()=>{}; },
    collection: c=>colApi(path+'/'+c)
  };}
  function revive(o){ if(!o) return o; const r=Object.assign({},o); if(typeof r.until==='number') r.until=ts(r.until); return r; }
  function colApi(path){ const q={
    doc: id=>docApi(path+'/'+(id||Math.random().toString(36).slice(2))),
    get: async()=>{ const docs=Object.keys(store).filter(k=>k.startsWith(path+'/')&&k.split('/').length===path.split('/').length+1).map(k=>({id:k.split('/').pop(), data:()=>revive(store[k])})); return {forEach:f=>docs.forEach(f), docs}; },
    orderBy:()=>q, limit:()=>q, where:(f,op,v)=>({get: async()=>{ const r=await q.get(); const docs=r.docs.filter(d=>d.data()[f]===v); return {forEach:fn=>docs.forEach(fn)}; }, limit(){return this;}}),
    listDocuments: async()=>[]
  }; return q; }
  function fire(){ subs.forEach(f=>f()); }
  const user = (uid, phone, email, name)=>({uid, phoneNumber:phone||null, email:email||null, displayName:name||null,
    getIdTokenResult: async()=>({claims:{admin: localStorage.getItem('__admin')==='1'}}), reload: async()=>{},
    get providerData(){ return [this.email?{providerId:'google.com'}:null, this.phoneNumber?{providerId:'phone'}:null].filter(Boolean); },
    updatePhoneNumber: async(cred)=>{ if(cred.code!=='123456') throw {code:'auth/invalid-verification-code'}; cur.phoneNumber=pendingPhone[cred.vid]; setUser(cur); },
    linkWithPhoneNumber: async(ph)=>({confirm: async(c)=>{ if(c!=='123456') throw {code:'auth/invalid-verification-code'}; cur.phoneNumber=ph; setUser(cur); return {user:cur}; }}) });
  const pendingPhone = {};
  function PhoneAuthProvider(){ this.verifyPhoneNumber = async(ph)=>{ const vid='v'+Math.random().toString(36).slice(2); pendingPhone[vid]=ph; return vid; }; }
  PhoneAuthProvider.credential = (vid, code)=>({vid, code});
  function setUser(u){ cur=u; localStorage.setItem('__user', JSON.stringify(u?{uid:u.uid,phoneNumber:u.phoneNumber,email:u.email,displayName:u.displayName}:null)); authSubs.forEach(f=>f(u)); }
  const authObj = {
    get currentUser(){ return cur; },
    onAuthStateChanged(f){ authSubs.push(f); const s=JSON.parse(localStorage.getItem('__user')||'null'); cur = s?user(s.uid,s.phoneNumber,s.email,s.displayName):null; setTimeout(()=>f(cur),10); },
    getRedirectResult: async()=>null,
    signInWithPhoneNumber: async(phone)=>({confirm: async(c)=>{ if(c!=='123456') throw {code:'auth/invalid-verification-code'}; const u=user('u_'+phone.replace(/\D/g,''), phone); setUser(u); return {user:u}; }}),
    signInWithPopup: async()=>{ const u=user('g_demo',null,'leanpacifictechnology@gmail.com','Ronnie (demo)'); setUser(u); return {user:u}; },
    signOut: async()=>setUser(null)
  };
  function RecaptchaVerifier(){ this.clear=()=>{}; }
  function GoogleAuthProvider(){ this.setCustomParameters=()=>{}; }
  const fsFn = ()=>({collection: colApi, batch:()=>{const ops=[];return {set:(r,d)=>ops.push(()=>r.set(d)), delete:(r)=>ops.push(()=>r.delete()), commit: async()=>{for(const o of ops) await o();}};}, enablePersistence: ()=>Promise.resolve()});
  fsFn.FieldValue={serverTimestamp:()=>({__sv:1})};
  const authFn=()=>authObj; authFn.RecaptchaVerifier=RecaptchaVerifier; authFn.GoogleAuthProvider=GoogleAuthProvider; authFn.PhoneAuthProvider=PhoneAuthProvider;
  window.firebase = { __mock:true, initializeApp(){}, auth: authFn, firestore: fsFn,
    app: ()=>({functions:()=>({httpsCallable: name=>async(data)=>{
      if(name==='createCheckout'){ const P=(window.OT_CONFIG.plans||[]).find(x=>x.id===data.plan)||{name:'Pro',monthly:9.99,yearly:99}; const ref='OT-'+Math.random().toString(36).slice(2,8).toUpperCase(); const prof=store['users/'+cur.uid]||{};
        store['payments/p_'+ref]={uid:cur.uid,plan:data.plan,planName:P.name,period:data.period,months:data.period==='yearly'?12:1,amount:P[data.period],reference:ref,status:'pending',name:prof.name||'',phone:cur.phoneNumber||''}; save();
        return {data:{manual:true,reference:ref,amount:P[data.period],planName:P.name,period:data.period}}; }
      if(name==='adminConfirmPayment'){ const p=store['payments/'+data.paymentId]; p.status='paid'; const e=store['entitlements/'+p.uid]||{}; const base=(!e.trial&&e.until>Date.now())?e.until:Date.now(); store['entitlements/'+p.uid]={plan:p.plan,trial:false,until:base+p.months*30*864e5}; save(); fire(); return {data:{ok:true}}; }
      if(name==='adminSetPlan'){ store['entitlements/'+data.uid]= data.plan==='free'?{plan:'free',trial:false,until:Date.now()}:{plan:data.plan,trial:false,until:Date.now()+data.months*30*864e5}; save(); fire(); return {data:{ok:true}}; }
      if(name==='checkAdmin'){ return {data:{admin: localStorage.getItem('__admin')==='1'}}; }
      if(name==='deleteMyAccount'){ Object.keys(store).forEach(k=>{ if(k.includes(cur.uid)) delete store[k]; }); save(); return {data:{ok:true}}; }
      return {data:{}};
    }})}) };
})();
