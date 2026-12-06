# HelloTalk Learning Portal

একটি Netlify Functions-ভিত্তিক ক্লাসরুম পোর্টাল। শিক্ষার্থীদের পৃষ্ঠা `/`; আলাদা শিক্ষক কর্মক্ষেত্র `/teacher.html`। শিক্ষার্থীর পৃষ্ঠায় শিক্ষক কনসোলের কোনো লিংক নেই। API প্রতিটি শিক্ষক-অ্যাকশন সার্ভারে যাচাই করে; শুধু পৃষ্ঠা লুকিয়ে রাখা নয়।

## যা আছে

- শিক্ষার্থী HelloTalk ID/নাম দিয়ে নিজস্ব পোর্টাল অ্যাকাউন্ট খুলতে ও সাইন ইন করতে পারে। এই পাসওয়ার্ড HelloTalk অ্যাপে কাজ করে না।
- ছয়টি প্রাথমিক কোর্স, কোর্সে যোগ দেওয়ার অনুরোধ এবং শিক্ষক অনুমোদন।
- শিক্ষক PDF, presentation, document বা video আপলোড করে কোর্সে প্রকাশ করতে পারেন। ফাইল Netlify Blobs-এ থাকে। আপলোডের সীমা 4 MB।
- APU-ধাঁচের 6-সংখ্যার উপস্থিতি কোড, মেয়াদ, একবার check-in, শিক্ষার্থীভিত্তিক উপস্থিতি রেজিস্টার।
- শিক্ষক timed multiple-choice quiz এবং deadline-সহ assignment বানাতে পারেন। কুইজের সঠিক উত্তর সার্ভারে থাকে এবং ফল সার্ভার হিসাব করে।
- শিক্ষার্থীরা PDF/video assignment জমা দিতে পারে; শিক্ষক জমা ডাউনলোড করতে পারেন।
- কোর্সভিত্তিক পড়ার অগ্রগতি, উপস্থিতি ও কুইজের ফল।\n- প্রত্যেক শিক্ষার্থীর আলাদা `HK12345`-ধাঁচের HelloTalk Learning ID থাকে; ID card-এ নাম, ID এবং HelloTalk logo দেখায়, এবং এই ID দিয়ে sign in করা যায়।\n- শিক্ষক ও শিক্ষার্থীর মধ্যে private text-message inbox, unread count এবং conversation history।\n- শিক্ষক grade ও feedback গোপন রাখতে বা প্রকাশ করতে পারেন; প্রকাশিত module results APU undergraduate grade-point bands-এর reference format দেখায়।

## নিরাপত্তা ও ডেটা

- শিক্ষক লগইন কেবল `/teacher.html`-এ। `TEACHER_PASSWORD` শুধু Netlify-এর Functions-scope environment variable-এ রাখুন; কোডে বা `.env.example`-এ আসল পাসওয়ার্ড লিখবেন না।
- শিক্ষার্থী পাসওয়ার্ড scrypt দিয়ে hash হয়। Session cookie `HttpOnly`, `Secure` এবং `SameSite=Strict`.
- `SESSION_SECRET`-ও Netlify environment variable-এ রাখতে হবে।
- Netlify Blobs site-wide store-এ course records/files থাকে; data deploy-গুলোর মধ্যে টিকে থাকে। ছোট/মাঝারি ক্লাসের জন্য এই prototype। বড় ক্লাস, রিপোর্টিং বা আরও জটিল query দরকার হলে relational database ব্যবহার করুন।

## Netlify-তে চালু করা

Netlify Drop শুধু static file প্রকাশ করে; এই পোর্টালের Functions ও shared storage চালাতে project deploy প্রয়োজন।

1. এই project-টি আপনার private Git repository-তে push করুন, অথবা local project থেকে Netlify CLI দিয়ে deploy করুন। Build settings: publish directory `public`; functions directory `netlify/functions`.
2. Netlify Project configuration → Environment variables-এ Functions scope-এ `SESSION_SECRET` ও `TEACHER_PASSWORD` যোগ করুন। Secret দুটিকে secret হিসেবে চিহ্নিত করুন। `SESSION_SECRET` কমপক্ষে 32 random character এবং `TEACHER_PASSWORD` কমপক্ষে 12 character রাখুন।
3. Environment variable যোগ করার পর নতুন deploy দিন।
4. শিক্ষার্থীদের জন্য site root URL দিন। শিক্ষক হিসেবে আলাদা `/teacher.html` URL খুলে sign in করুন।

লোকাল development-এর জন্য `.env.example` কপি করে `.env` বানিয়ে আলাদা development secret দিন, তারপর:

```powershell
npm install
npx netlify dev
```

Production deploy-এর আগে পরীক্ষা করুন যে Netlify Blobs storage চালু আছে, Functions environment variables সঠিক scope-এ আছে, এবং শিক্ষক কেবল সঠিক পাসওয়ার্ডে sign in করতে পারেন। এই project HelloTalk-এর নিজস্ব account system-এর সঙ্গে যুক্ত নয়।
