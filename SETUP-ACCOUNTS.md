# Ora Tautai: switching on accounts and subscriptions

Accounts stay **off** until Firebase is set up. Until then the app keeps working with everything unlocked.

## 1. Firebase project (about 20 minutes)
1. Go to https://console.firebase.google.com and click **Add project**. Name it `oro-tautai` and leave Analytics off.
2. Click **Upgrade → Blaze (pay as you go)**. This is needed for text codes and the payment functions. In Google Cloud billing, set a budget alert (for example US$10 a month).
3. Go to **Build → Authentication → Get started → Sign-in method** and enable:
   - **Google** (choose your support email)
   - **Phone**
4. Still in Authentication, open **Settings**:
   - **Authorized domains**: add `orotautai.com`, `www.orotautai.com` and `leanpacifictechnology-dev.github.io` (done 21 Dec 2026)
   - **SMS region policy**: choose **Allow** and pick Cook Islands, New Zealand, Australia (add others later). This blocks text-code fraud from other countries.
5. Go to **Build → Firestore Database → Create database**. Set the location to **australia-southeast1 (Sydney)** and choose **Production mode**.
6. Go to **Project settings (gear) → General → Your apps → Web (</>)**. Name it `Ora Tautai web` and copy the `firebaseConfig` block. Send it to Claude; it is safe to share.

## 2. Let GitHub deploy the backend
1. In Firebase, go to **Project settings → Service accounts → Generate new private key**. A JSON file downloads. **Don't send this to anyone.**
2. In Google Cloud console → **IAM**, find the `firebase-adminsdk-…` account and click **Edit**. Add these roles: **Editor**, **Cloud Functions Admin**, **Service Account User**.
3. In the GitHub repo, go to **Settings → Secrets and variables → Actions**.
   - Under **Secrets**, add:
     - `FIREBASE_SERVICE_ACCOUNT`: paste the whole JSON file
     - `ADMIN_PHONES`: your mobile, e.g. `+68255123` (comma-separate more than one)
     - `ADMIN_EMAILS`: optional extra admin emails
     - Default admin: **leanpacifictechnology@gmail.com** (log in with Google). Add more with `ADMIN_EMAILS`.
   - Under **Variables**, add `FIREBASE_PROJECT_ID`: your project ID (shown in Project settings)

## 2b. Switch accounts on
The web config is already in `js/config.js` (project `oro-tautai`). Once the GitHub "Deploy Firebase backend" action has run successfully, set `accounts: true` in `js/config.js`.

## 3. Bank of the Cook Islands card payments
Ask BCI Merchant Services for **online / e-commerce card payments (internet payment gateway)** for Lean Fibertech Ltd. Ask for:
- the integration guide (API documentation)
- test (sandbox) merchant credentials
- confirmation that they support a hosted payment page with a return URL and a payment notification (callback)

Until that's in place, customers pay by **bank transfer** with a reference number. You confirm each one in the app: **Account → Admin → Mark paid**.
Put your BCI account number in `js/config.js` (`bankTransfer.accountNumber`).
