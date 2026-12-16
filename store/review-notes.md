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
Diaspora Connect Farmers SACCO is a member-owned savings and credit co-operative in Uganda. Members use the app to see their savings, shares and statements, send deposit and withdrawal requests to the SACCO office, apply for a loan from the SACCO, and chat with the office. Staff (Admin, Accountant, Secretary, Board, farm staff) manage the SACCO's records. Staff accounts require two-step login with an authenticator app, so the review account is a member account.

New members apply in the app (Sign Up), and the SACCO's Admin approves them before they can sign in. The review account is already approved.

**Money**
The app does not move money and has no in-app purchases. Members pay into the SACCO's bank or mobile money accounts outside the app. The app records the request, and the SACCO office checks and approves it.

**Loans**
The SACCO lends only to its own members, with its own money, under its licence. A member applies in My Loans and an Admin of the SACCO approves or refuses it. Nothing is paid out by the app.
- Time to pay back: 3 to 60 months. Full repayment in 60 days or less is not possible.
- Highest APR: 36%. The app and the database refuse anything above it.
- Before applying, the member sees the interest, APR, total to pay, monthly payment, and the first and last payment dates.

**Chat**
Members write only to the SACCO office, never to other members. Every message from the other person has Report, with Block next to it. Reports go to the Admin, who can remove the message. Messages with abusive words are refused.

**AI**
Only the SACCO's Admin has the AI advisor (Google Gemini). Members are asked in the app if their name, phone and email may be sent to it. Until they allow it, only their member number is sent. They can change this in Settings.

**Account deletion**
Settings → Delete my account. The login, photo and next of kin are deleted at once. Financial records stay with the SACCO as the law requires. Explained at https://diasporaconnectt.com/delete-account.html

**Permissions**
- Microphone: only when the member records a voice note in the chat.
- Camera / photos: only when choosing a profile photo, a next of kin photo, or a photo for the chat.

**What makes it an app, not just a website** (in case Apple asks about guideline 4.2)
- Works without internet: the member's records are kept on the phone and open offline.
- Voice notes in the chat, with the microphone.
- Statements and reports are made as PDF or Excel and shared through the phone's share sheet.

**Contact**
info@diasporaconnectt.com · +256 747 325 565
