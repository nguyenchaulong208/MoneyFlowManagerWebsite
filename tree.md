├── index.html, styles.css (649 dòng), app.js (1935 dòng)  ← SPA thuần, không framework
├── server.js               ← static server local, cổng 3000
├── scripts/build.js        ← kiểm tra env, chặn service-role key, copy ra dist/ và tạo supabase-config.js
├── vercel.json             ← npm run build → dist
├── supabase-config.example.js
├── assets/icon.png
├── supabase/
│   ├── schema.sql          ← schema nền (474 dòng)
│   ├── config.toml
│   ├── functions/send-invite/index.ts   ← Edge Function gửi lời mời qua Resend
│   ├── migrations/         ← 9 file, từ 20261127000000 đến 20261130100000
│   │                          (lớn nhất: account_movement_ledger, 1304 dòng)
│   └── verification/       ← ledger-parity.sql, rpc-diagnostics.sql
├── tests/                  ← startup, ledger, ledger.integration (PGlite), sharing
└── test_migration.mjs
