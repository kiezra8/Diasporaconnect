# Putting Diaspora Connect on Google Play and the App Store

The website and the phone apps are the same app. The `android` and `ios` folders wrap it for the two stores. GitHub builds both apps for you, so you do not need Android Studio or a Mac.

**What is ready in the code**
- Android and iPhone projects: app id `com.diasporaconnectt.app`, name "Diaspora Connect"
- App icon and splash screen, made from the SACCO logo (`assets/`)
- Microphone, camera and photo permissions, with the messages Apple requires
- Inside the apps: they open on Sign in, reports become PDFs, Excel/PDF/CSV files open the share sheet, and the Android back button works
- Delete my account in member Settings (both stores require this)
- Privacy policy and account-deletion pages on the website
- Two GitHub workflows that build the signed apps
- Store text, privacy answers, reviewer notes, icon, feature graphic and screenshots (this folder)

**What only you can do**: open the store accounts, keep the signing keys, and press submit. The steps are below.

---

## 1. Publish this update first

1. Run the whole of `supabase/schema.sql` in the Supabase SQL Editor (it adds Delete my account).
2. Supabase → Edge Functions → `sacco-ai` → Code: replace it with `supabase/functions/sacco-ai/index.ts` and deploy. The advisor then also answers inside the apps.
3. Run `git add -A`, then `git commit -m "Phone apps"`, then `git push`. After Cloudflare updates, check that https://diasporaconnectt.com/privacy.html and https://diasporaconnectt.com/delete-account.html open.

## 2. Before either store

1. **Organisation accounts.** Apple only accepts finance apps from the organisation itself, not from a private person. Google also strongly prefers an organisation account. Both need a free **D-U-N-S number** for the SACCO: https://www.dnb.com/duns/get-a-duns.html. It can take up to 2 weeks, so start now.
2. **Documents ready**: the SACCO's registration certificate and UMRA licence. Either store may ask for them.
3. **Human check (Turnstile).** Only if you set `VITE_TURNSTILE_SITE_KEY` in Cloudflare:
   - In Cloudflare → Turnstile → your widget → Hostnames, add `localhost` (that is what the apps run on).
   - In GitHub → Settings → Secrets and variables → Actions → **Variables**, add `VITE_TURNSTILE_SITE_KEY` with the same value.

   If you never set it, skip this step.
4. **Review account.** Sign in as Admin and use Register member to add a made-up member:
   - name **App Review**, email `review@diasporaconnectt.com`, a strong password
   - a few made-up savings
   - the loan interest set in Admin → Loans, and one made-up loan, so that My Loans is not empty

   Put the email and password into `review-notes.md`. Never use a real member's account.

## 3. Google Play

### 3.1 Account
Create a Google Play Console account at https://play.google.com/console (one-time US$25) as an **Organisation**.

A new *personal* account must first run a closed test with at least 12 testers for 14 days before it can publish. An organisation account does not have to.

### 3.2 The upload key (once)
The upload key signs every Android update. Keep it safe: losing it means asking Google to reset it.

1. Install **Android Studio** (free) from https://developer.android.com/studio. It includes the `keytool` program.
2. In PowerShell, run this. It asks for a password: choose a strong one and keep it.
   ```powershell
   & "C:\Program Files\Android\Android Studio\jbr\bin\keytool.exe" -genkeypair -v -keystore "$HOME\Documents\diaspora-upload.jks" -alias upload -keyalg RSA -keysize 2048 -validity 10000
   ```
3. Back up `Documents\diaspora-upload.jks` and the password somewhere safe, for example a password manager. **Never** put it in the project folder or on GitHub.
4. Copy the key as text:
   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Documents\diaspora-upload.jks")) | Set-Clipboard
   ```
5. GitHub → your repository → Settings → Secrets and variables → Actions → **New repository secret**, four times:

   | Name | Value |
   |---|---|
   | `ANDROID_KEYSTORE_BASE64` | paste (from step 4) |
   | `ANDROID_KEYSTORE_PASSWORD` | the password |
   | `ANDROID_KEY_ALIAS` | `upload` |
   | `ANDROID_KEY_PASSWORD` | the same password |

### 3.3 Build
GitHub → **Actions** → **Android app (Google Play)** → **Run workflow** → version `1.0.0` → Run. After about 10 minutes, open the run and download the file under **Artifacts**. Unzip it to get `app-release.aab`.

### 3.4 Play Console
1. **Create app**: name `Diaspora Connect SACCO`, App, Free, English.
2. **App content**: fill each form from `privacy-answers.md`:
   - privacy policy URL
   - Ads: No
   - App access: the review account
   - Content rating
   - Target audience: 18+
   - Data safety
   - Financial features
   - Government, News, Health: No
3. **Store listing**: the text in `listing.md`, the icon `play-icon-512.png`, the feature graphic, and the screenshots from `screenshots/android`.
4. **Testing → Internal testing**: create a release, upload `app-release.aab`, and add your own Gmail as a tester. Install it from the link on a real Android phone and go through section 6.
5. **Accept Play App Signing** when asked: Google keeps the final signing key, and you keep the upload key.
6. **Production → Create release**: use the same `.aab` (or a newer build), choose the countries, then **Send for review**. The first review usually takes a few days.

## 4. App Store (iPhone)

### 4.1 Account
Join the Apple Developer Program at https://developer.apple.com/programs/enroll/ (US$99 a year) as an **Organisation**, with the D-U-N-S number.

When it is approved, find the **Team ID**: developer.apple.com → Account → Membership details (10 letters and numbers).

### 4.2 App id and app record
1. developer.apple.com → Certificates, Identifiers & Profiles → **Identifiers** → + → App IDs → App:
   - description: `Diaspora Connect`
   - Bundle ID (Explicit): `com.diasporaconnectt.app`
   - no extra capabilities
2. https://appstoreconnect.apple.com → **Apps** → + → **New App**:
   - platform iOS
   - name `Diaspora Connect SACCO`
   - language English
   - Bundle ID `com.diasporaconnectt.app`
   - SKU `diasporaconnect`

### 4.3 Key for GitHub (once)
1. App Store Connect → **Users and Access** → **Integrations** → App Store Connect API → **Team Keys** → +. Name it `GitHub`, Access **Admin**.
2. Download the `.p8` file. It can only be downloaded once, so back it up safely. Note the **Key ID** and the **Issuer ID** shown on that page.
3. Add four GitHub secrets, as in 3.2:

   | Name | Value |
   |---|---|
   | `APPLE_TEAM_ID` | Team ID |
   | `ASC_KEY_ID` | Key ID |
   | `ASC_ISSUER_ID` | Issuer ID |
   | `ASC_KEY_P8` | open the `.p8` file in Notepad and paste **all** of it, including the BEGIN and END lines |

### 4.4 Build
GitHub → **Actions** → **iPhone app (App Store)** → **Run workflow** → version `1.0.0`.

After about 20 minutes it is uploaded. App Store Connect → your app → **TestFlight** shows it after Apple processes it (up to 30 minutes). Install **TestFlight** on an iPhone, add yourself as a tester, install the app and go through section 6.

### 4.5 Listing and submission
In App Store Connect → your app:
1. **App Information**: category Finance (secondary Business), age rating from `privacy-answers.md`, content rights: No third-party content.
2. **App Privacy**: answers from `privacy-answers.md`, and the privacy policy URL.
3. **Pricing and Availability**: Free, choose the countries.
4. **The 1.0 version page**:
   - screenshots from `screenshots/iphone` (6.9" display)
   - description, keywords, subtitle, support URL and marketing URL from `listing.md`
   - choose the build from TestFlight
   - **App Review Information**: the review account and notes from `review-notes.md`, and your contact details
5. **Add for Review** → **Submit**. Reviews usually take 1–3 days. If Apple asks questions, the answers are in `review-notes.md`.

## 5. Later updates

1. Make the change and push it as usual. The website updates by itself.
2. Run both workflows with a higher version (for example `1.0.1`). The build number goes up by itself.
3. **Google Play**: upload the new `.aab` in a new production release.
4. **App Store**: when the new build shows in TestFlight, create a new version (+ Version), choose the build, and submit.

Changes to the database (`schema.sql`) or the AI function reach the apps straight away, with no store update.

## 6. Test on a real phone before submitting

- [ ] The app opens on Sign in. The splash screen and icon look right.
- [ ] A member signs in, sees the dashboard, statement and next of kin.
- [ ] A staff member signs in with the authenticator code.
- [ ] Turn on airplane mode: the member's records still open.
- [ ] Deposit request, and chat with a photo and a voice note (allow the microphone when asked).
- [ ] Profile photo from the camera and from the gallery.
- [ ] Print statement / a report: a PDF is made and the share sheet opens.
- [ ] Admin → All Data → Excel and PDF: the share sheet opens.
- [ ] Android: the back button goes back a page.
- [ ] The privacy policy link opens in the browser.
- [ ] Settings → Delete my account works (test it on a made-up member, never the review account).

## 7. Building on your own computer (optional)

- **Android**, with Android Studio: run `npm run app:android`, then Build → Generate Signed App Bundle.
- **iPhone** (needs a Mac with Xcode): run `npm run app:ios`, then Product → Archive.
- **After changing the logo**: run `npm run app:icons` to remake the icons and splash screen from the files in `assets/`.

## 8. What works differently in the apps

- **No Google sign-in in the apps**: Google does not allow its sign-in inside apps. In the apps, members sign in with email and password. The website keeps Google sign-in.
- **Print buttons** make a PDF and open the share sheet, where the person can print, save or send it.
- **Email links** (confirm your email, reset your password) open the website. After that, the person signs in to the app as usual.
- **Reading the advisor's answers aloud** may not work on some Android phones. Typing and voice questions work.
