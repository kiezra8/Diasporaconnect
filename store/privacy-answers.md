# Privacy questions: what to answer

Both stores ask what data the app collects. These answers match the app as it is built, and the privacy policy at https://diasporaconnectt.com/privacy.html. If the app changes (for example, adding analytics), change these answers too.

## Google Play: App content → Data safety

**Does your app collect or share any of the required user data types?** Yes
**Is all of the user data collected by your app encrypted in transit?** Yes
**Do you provide a way for users to request that their data is deleted?** Yes. Link: https://diasporaconnectt.com/delete-account.html

"Shared" means given to another company for its own use. Supabase, Cloudflare and Google Gemini only process data for the SACCO, so Google counts them as **not shared**. Answer **Shared: No** for every type.

| Data type (Google's name) | Collected | Required or optional | Why (purposes to tick) |
|---|---|---|---|
| Personal info → Name | Yes | Required | App functionality, Account management |
| Personal info → Email address | Yes | Required | App functionality, Account management |
| Personal info → Phone number | Yes | Required | App functionality, Account management |
| Personal info → Address | Yes | Optional (next of kin) | App functionality |
| Personal info → Other info (date of birth, gender, next of kin) | Yes | Required | App functionality, Account management |
| Personal info → User IDs (member number) | Yes | Required | App functionality, Account management |
| Financial info → Other financial info (savings, shares, loans, payments) | Yes | Required | App functionality |
| Photos and videos → Photos | Yes | Optional | App functionality |
| Audio → Voice or sound recordings | Yes | Optional | App functionality |
| Messages → Other in-app messages | Yes | Optional | App functionality |
| App activity → Other actions (record of changes made) | Yes | Required | App functionality, Fraud prevention, security, and compliance |

Do **not** tick: location, contacts, calendar, web browsing, health, device IDs, advertising, analytics, crash logs.

**Other forms in App content**
- Ads: **No**
- App access: **All or some functionality is restricted** → add the review account from `review-notes.md`
- Target audience: **18 and over** only
- Content rating questionnaire: category **Utility, productivity, communication or other**. Answer **No** to violence, sexuality, gambling and the other content questions. "Users can interact": **Yes** (members chat with the SACCO office only). "Shares location": **No**. "Digital purchases": **No**.
- Financial features: tick the closest item about member savings in a co-operative, **and the personal loans item**, because members can now apply for a SACCO loan in the app. Loans run 3 to 60 months with an APR of at most 36%. Google may ask for proof that the SACCO is registered: have the registration certificate and the UMRA licence (Tier 4) ready.
- Government app: **No**. News app: **No**. Health app: **No**.

## Apple: App Store Connect → App Privacy

**Do you or your third-party partners collect data from this app?** Yes
For every type below: **Linked to the user's identity: Yes**, **Used for tracking: No**, purpose **App Functionality**.

| Apple's data type | Notes |
|---|---|
| Contact Info → Name | |
| Contact Info → Email Address | |
| Contact Info → Phone Number | |
| Contact Info → Physical Address | next of kin's address (optional) |
| Financial Info → Other Financial Info | savings, shares, loans, payments |
| User Content → Photos or Videos | profile, next of kin and chat photos |
| User Content → Audio Data | voice notes and voice questions |
| User Content → Other User Content | chat messages |
| Identifiers → User ID | member number |
| Sensitive Info | **No** (no ID documents are collected) |

Do **not** tick: Location, Contacts, Browsing History, Search History, Usage Data, Diagnostics, Purchases, Health.

**Age rating** (App Information → Age Rating): answer **None** or **No** for violence, sexual content, gambling and similar. Answer **Yes** if it asks about messaging or chat (members write to the SACCO office). Then set the age so only adults can download: choose **18+** if offered, or turn on **Restrict to 18+** under the age options.

**Encryption** (asked when a build is uploaded): already answered in the app (`ITSAppUsesNonExemptEncryption = NO`). The app only uses standard HTTPS.
