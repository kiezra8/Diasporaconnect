# Notes for the app reviewers

Paste the text below into:
- **Google Play** → App content → App access → "All or some functionality is restricted" → add instructions
- **App Store Connect** → the version → App Review Information → Sign-in required (user name and password) and Notes

First make the review account (see `README.md`, step 2.4), then replace the two `<…>` values.

---

**Sign-in for review**
Email: `<review account email>`
Password: `<review account password>`

This is a test member account with made-up figures. It is not a real person.

**About the app**
Diaspora Connect Farmers SACCO is a member-owned savings and credit co-operative in Uganda. Members use the app to see their savings, shares and statements, send deposit and withdrawal requests to the SACCO office, and chat with the office. Staff (Admin, Accountant, Secretary, Board, farm staff) manage the SACCO's records. Staff accounts require two-step login with an authenticator app, so the review account is a member account.

New members apply in the app (Sign Up), and the SACCO's Admin approves them before they can sign in. The review account is already approved.

**Money**
The app does not move money and has no in-app purchases. Members pay into the SACCO's bank or mobile money accounts outside the app. The app records the request, and the SACCO office checks and approves it. Members do not apply for or receive loans in the app.

**Account deletion**
Settings → Delete my account. The login, photo and next of kin are deleted at once. Financial records stay with the SACCO as the law requires. Explained at https://diasporaconnectt.com/delete-account.html

**Permissions**
- Microphone: only when the member records a voice note in the chat.
- Camera / photos: only when choosing a profile photo, a next of kin photo, or a photo for the chat.

**What makes it an app, not just a website** (in case Apple asks about guideline 4.2)
- Works without internet: the member's records are kept on the phone and open offline.
- Voice notes in the chat, with the microphone.
- Statements and reports are made as PDF or Excel and shared through the phone's share sheet.
- The Android back button works through the app's pages.

**Contact**
info@diasporaconnectt.com · +256 747 325 565
