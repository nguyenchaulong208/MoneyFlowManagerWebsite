# Kiến trúc repository — Dòng Tiền

Tài liệu này mô tả mã nguồn đang được theo dõi trong repository: ứng dụng tài chính cá nhân/không gian gia đình, chạy bằng HTML/CSS/JavaScript thuần và Supabase. Đây là hướng dẫn định vị cấu trúc, luồng dữ liệu, các hàm trọng yếu và quan hệ giữa chúng; không thay thế hướng dẫn triển khai trong [README.md](README.md).

## 1. Công nghệ và cách chạy

- **Frontend:** HTML, CSS và JavaScript thuần; không có framework hoặc bundler phía client. Phần lớn ứng dụng nằm trong một IIFE lớn ở `app.js`.
- **Backend dữ liệu:** Supabase Auth, Postgres, PostgREST/RPC và Row Level Security (RLS). Trình duyệt dùng Supabase JavaScript SDK từ CDN.
- **Edge Function:** Deno/TypeScript, dùng Supabase RPC và Resend để gửi email mời.
- **Local server:** `server.js` phục vụ static files tại `127.0.0.1:3000`.
- **Build/deploy:** `scripts/build.js` kiểm tra cấu hình Supabase rồi đóng gói `index.html`, CSS, JavaScript và assets vào `dist/`; Vercel phục vụ thư mục này.
- **Kiểm thử:** Node.js Test Runner; PGlite mô phỏng một phần PostgreSQL cho integration tests.

```text
npm start                 -> server.js -> http://127.0.0.1:3000
npm run build             -> scripts/build.js -> dist/
npm run check             -> node --check các file JavaScript chính
npm test                  -> node --test
```

## 2. Cây file hiện tại

```text
.
├── index.html                         # Shell, trang, form, dialog và điểm nạp script
├── styles.css                         # Design tokens, layout và responsive UI
├── app.js                             # State, auth, truy vấn, xử lý form, render và event
├── comparison-chart.js                # Hàm render biểu đồ so sánh dạng SVG
├── server.js                          # Static server cho phát triển local
├── scripts/
│   └── build.js                       # Kiểm tra env và tạo dist/
├── assets/
│   └── icon.png
├── supabase-config.example.js         # Mẫu URL và public anon/publishable key
├── supabase/
│   ├── config.toml                    # Cấu hình local Supabase Functions
│   ├── schema.sql                     # Schema nền, không chứa toàn bộ schema hiện hành
│   ├── functions/
│   │   └── send-invite/index.ts       # Edge Function gửi lời mời qua Resend
│   ├── migrations/                    # Các phần mở rộng theo thứ tự timestamp
│   └── verification/
│       ├── ledger-parity.sql           # Đối chiếu sổ và số dư
│       └── rpc-diagnostics.sql         # Kiểm tra RPC đã được cài đặt
├── tests/
│   ├── startup.test.js                 # Startup, UI, auth và luồng client
│   ├── ledger.test.js                  # Quy tắc sổ, schema và UI
│   ├── ledger.integration.test.mjs     # Hàm/trigger SQL chạy qua PGlite
│   └── sharing.test.js                 # RLS, lời mời và giới hạn client
├── test_migration.mjs                  # Script thử nghiệm rời, không phải suite chuẩn
├── tree.txt                            # Snapshot cây cũ; không phản ánh chính xác repo hiện tại
├── package.json / package-lock.json
├── vercel.json                         # Build output và HTTP security headers
└── README.md                           # Chạy app, cấu hình Supabase và triển khai
```

## 3. Sơ đồ tổng thể

```text
Người dùng
  │
  ▼
index.html ── cấu trúc trang, form, dialog
  ├── styles.css ── layout, màu, trạng thái và breakpoint
  ├── Supabase JS CDN
  ├── supabase-config.js ── URL + public key (được tạo lúc build hoặc cấu hình local)
  ├── comparison-chart.js ── FinanceComparisonChart.render(...)
  └── app.js
       ├── auth/session + chọn không gian
       ├── gọi Supabase table queries / RPC
       ├── chuẩn hóa state trong bộ nhớ
       ├── render các trang và dialog
       └── gửi thao tác ghi về Supabase
              │
              ▼
       Postgres + RLS + RPC + trigger
         ├── dữ liệu theo space_id
         ├── RPC kiểm tra membership/quyền
         └── account_movements cập nhật số dư tài khoản

Gửi email mời (đường riêng):
app/deployment caller ──Bearer user token──> Edge Function send-invite
                                             ├── xác thực user và gọi create_space_invite RPC
                                             ├── gửi email qua Resend
                                             └── nếu gửi lỗi: gọi revoke_space_invite RPC
```

Trong frontend, `app.js` là lớp điều phối; không có router/component framework riêng. Trạng thái tài chính được nạp vào bộ nhớ theo không gian đang chọn. Database/RLS mới là ranh giới bảo vệ dữ liệu; ẩn nút trên UI không thay thế kiểm tra quyền phía server.

## 4. Cấu trúc giao diện

```text
index.html
├── authGate                         # Chặn nội dung trước khi xác thực/tải xong
└── appContent
    ├── sidebar + topbar + spacePicker
    ├── overviewPage
    │   ├── tài sản ròng
    │   ├── tổng tài sản / nợ theo loại
    │   ├── dòng tiền tháng và giao dịch gần đây
    ├── transactionsPage
    │   ├── lọc tất cả / thu nhập / chi tiêu
    │   ├── danh sách keyset-paginated
    │   └── tổng hợp giao dịch của các space người dùng được xem
    ├── assetsPage
    │   ├── tài sản / khoản phải trả
    │   ├── accountListDialog
    │   └── lịch sử số dư theo tài khoản
    ├── analysisPage
    │   ├── chọn tháng
    │   ├── chỉ số tài chính và cơ cấu tài sản/nợ
    │   ├── biểu đồ so sánh tháng hiện tại/trước
    │   └── chi tiêu theo danh mục
    ├── bottom-nav                    # Dùng trên viewport nhỏ
    ├── formModal                     # Giao dịch, tài sản, khoản nợ
    └── settingsModal
        ├── Tài khoản                 # Auth, import dữ liệu local
        ├── Gia đình                  # Thành viên, lời mời, chia sẻ
        ├── Danh mục                  # Category và finance type
        └── Dữ liệu                   # Export/import/xóa dữ liệu cá nhân
```

`styles.css` dùng CSS custom properties tại `:root` cho màu, khoảng cách, radius và motion; các nhóm CSS được viết trực tiếp theo component/page, không dùng preprocessor. Layout chuyển sang bottom navigation ở màn hình dưới 900px; các breakpoint tiếp theo xử lý màn hình nhỏ, modal, danh sách và bảng. Có focus-visible, skip link, vùng cuộn lịch sử và hỗ trợ reduced motion.

## 5. Các module và luồng hàm frontend

### 5.1. Entry, state và khởi động

`app.js` giữ state trong closure: `data`, `activeUser`, `activeSpace`, `spaces`, trạng thái đăng nhập/chuyển space, bộ lọc và trạng thái lịch sử tài khoản. Dữ liệu cũ trong `localStorage` chỉ được đọc để người dùng chủ động chuyển lên cloud; app không ghi sổ tài chính mới vào localStorage.

```text
initializeSupabase()
  ├── kiểm tra cấu hình/public key và thư viện CDN
  ├── đăng ký onAuthStateChange
  └── checkAuthSession()
       ├── withStartupTimeout()
       └── handleSession()
            ├── [nếu có invite token] accept_space_invite
            ├── loadSpaces()
            ├── chọn space đã lưu hoặc space cá nhân mặc định
            ├── loadSpaceData()
            ├── navigate('overview')
            └── renderConnection() + renderAll() + renderFamilyManagement()
```

Các hàm liên quan lỗi khởi động gồm `rpcWithName`, `startupErrorCode`, `startupErrorMessage` và `failAuthStartup`. Chúng thêm tên RPC/mã lỗi hữu ích, đặt giới hạn thời gian chờ, xóa dữ liệu UI đang dở và hiển thị thao tác thử lại. `authGeneration`, `sessionCheckGeneration` và `spaceSwitchGeneration` ngăn response cũ ghi đè trạng thái của lần đăng nhập/chuyển space mới hơn.

### 5.2. Chuẩn hóa dữ liệu và quy tắc tiền

Các helper dùng xuyên UI:

- `financialNumber`, `financialArray`, `financialObject`: kiểm tra dữ liệu trả về trước khi render.
- `formatMoney`, `compactMoney`, `formatRatio`: định dạng VND và tỷ lệ theo locale `vi-VN`.
- `parseMoneyInput`, `formatMoneyInput`: parse tiền nhập và chèn dấu phân cách hàng nghìn, giữ vị trí caret; phần thập phân không bị âm thầm làm tròn.
- `localDateInputValue`, `transactionDateTimestamp`: chuyển giữa ngày local trong form và timestamp lưu transaction.
- `escapeHtml`: escape dữ liệu động trước khi tạo HTML.
- `mergeLabeledAmounts`: gộp nhãn summary theo chữ thường/trim, cộng amount và sắp xếp lại theo tổng.
- `validateData`: kiểm tra cấu trúc và các liên kết trong JSON backup.

### 5.3. Nạp dữ liệu và render

```text
loadSpaceData(spaceId, filter)
  ├── fetchVisibleTransactionPage()       # Giao dịch xem được từ các member space
  ├── fetchVisibleTransactionPage()       # 4 dòng gần đây
  ├── get_visible_transaction_summary     # Đếm/tổng giao dịch trên các space thành viên
  ├── fetchAccountPage(asset/liability)   # Tài sản và nợ của space hiện tại
  ├── fetchLiquidAssetPage()
  ├── query transaction_categories
  ├── query space_finance_types
  ├── get_space_financial_summary_v2
  └── get_space_financial_summary_comparison
       └── kiểm tra và chuẩn hóa số liệu -> trả state `data`

renderAll()
  ├── renderOverview()
  ├── renderTransactions()
  ├── renderAssets()
  ├── renderAnalysis()
  ├── renderCategoryManager()
  └── renderFinanceTypeManager()
```

Các loader dùng page size giới hạn và cursor keyset: `fetchTransactionPage`, `fetchAccountPage`, `fetchLiquidAssetPage`, `fetchMovementPage`, `fetchAccountHistoryPage`. `fetchAllTransactions`, `fetchAllAccounts` và `fetchAllMovements` chỉ dùng cho backup cần toàn bộ dữ liệu. `reloadTransactions`, `loadMoreAccounts` và `loadMoreAccountHistory` quản lý nạp tiếp khi người dùng yêu cầu.

### 5.4. Giao dịch và biến động số dư

```text
openForm() / editItem()
  └── renderTransactionFields()
       └── pendingTransactionLinks()
            └── buildBalanceLinks()
                 ├── xác định tài khoản nguồn/đối ứng và tăng/giảm
                 └── assertSufficientBalances()
                      └── submit #financeForm
                           ├── chuyển khoản -> RPC record_account_transfer
                           ├── thu/chi -> INSERT/UPDATE transactions
                           └── tài sản/nợ -> INSERT/UPDATE assets/debts
                                └── database trigger ghi account_movements
                                     └── trigger cập nhật số dư tài khoản
```

`transactionLegs` và `transactionFormState` chuyển liên kết SQL thành mô hình nguồn/đối ứng để form sửa giao dịch cũ. Quy tắc chính:

- Chi tiêu/thu nhập có thể không liên kết tài khoản; nếu có, số dư được cập nhật theo từng leg.
- Mua/bán tài sản, vay và trả nợ tạo leg đối ứng, không phải giao dịch thu/chi độc lập thứ hai.
- Chuyển khoản dùng RPC riêng để ghi hai phía tài sản trong một thao tác.
- Sửa giao dịch được trigger đảo tác động cũ rồi ghi tác động mới; xóa giao dịch xóa movement liên quan và hoàn số dư.
- Sửa số dư tài sản/nợ trực tiếp tạo adjustment audit log riêng, không giả làm giao dịch.

`transactionRow` hiển thị space nguồn; giao dịch của space khác chỉ đọc được trong màn hình hiện tại. `deleteBy` giới hạn xóa transaction trực tiếp cho space hiện tại và xóa tài khoản qua RPC `remove_space_account`.

### 5.5. Lịch sử tài khoản và báo cáo

```text
Chọn tài khoản
  -> openAccountHistory()
  -> fetchAccountHistoryPage()
  -> RPC list_account_balance_history
  -> renderAccountHistory()
       -> thời điểm + loại biến động + tăng/giảm + running_balance

Lịch sử giao dịch
  -> list_visible_space_transactions
       ├── union transactions (thu/chi)
       └── ghép hai account_movements cùng transfer_id -> một dòng chuyển khoản
  -> renderTransactions() -> transactionRow()
       ├── phân biệt transfer khỏi income/expense
       └── số tiền chuyển không cộng vào dòng tiền ròng

Chọn tháng
  -> reportPeriod()
  -> loadSpaceData() với khoảng tháng
  -> RPC summary_v2 + summary_comparison
  -> renderAnalysis()
       └── FinanceComparisonChart.render()
```

RPC lịch sử tính `running_balance` ở PostgreSQL bằng window sum trên thứ tự thời gian, trước khi trả từng trang. `renderAccountHistory` hiển thị trường này; client không tính lại từ riêng trang đang xem. Báo cáo dùng aggregate phía database, không cộng từ danh sách đã tải trên trình duyệt.

### 5.6. Space gia đình và cài đặt

`switchSpace` nạp dữ liệu trước khi commit space mới; nếu thất bại, giữ space cũ. `refreshSpaces` nạp lại danh sách sau khi tạo/tham gia/xóa space.

```text
renderFamilyManagement()
  ├── query space_members + role hiện tại
  ├── renderShareableAccounts() -> RPC list_shareable_accounts
  ├── query space_invites (manager only)
  └── thao tác qua RPC:
       create_family_space / create_space_invite / accept_space_invite
       revoke_space_invite / remove_space_member / set_space_member_role
       delete_family_space / set_account_share
```

`renderCategoryManager` và `renderFinanceTypeManager` đi với các thao tác tạo, đổi tên, xóa hoặc lưu trữ category/type. Các thao tác ghi gọi RPC để server kiểm tra membership và tham chiếu; cấu hình đang được dùng được lưu trữ thay vì xóa nhãn lịch sử.

### 5.7. Sao lưu và xác thực

- `replaceCloudData` chỉ cho thay thế/xóa dữ liệu trong personal space và gọi RPC `replace_financial_data`.
- Export tạo JSON `dong-tien-backup-v2`, nạp đủ các trang transaction/account/movement.
- Import nhận v1/v2, gọi `validateData`, loại adjustment khỏi movement import rồi xác nhận trước khi thay thế.
- `authForm` hỗ trợ email/password; `googleSignIn` dùng Supabase OAuth; `signOutButton` đăng xuất.
- `openSettings`, `closeSettings`, `openForm`, `closeForm`, `restoreModalFocus` và handler bàn phím quản lý dialog/focus.

## 6. Database và các migration

### 6.1. Mô hình dữ liệu

```text
auth.users
  └── spaces (personal | family)
       ├── space_members (owner | admin | member)
       ├── transactions
       │    └── account_movements (liên kết transaction và tối đa hai legs)
       ├── assets ────────────────┐
       ├── debts ─────────────────┤ account_movements
       ├── transaction_categories │
       ├── space_finance_types ───┘ (loại/nhãn và cờ thanh khoản)
       ├── account_balance_adjustment_logs (audit điều chỉnh thủ công)
       └── space_invites (token hash, hạn dùng, trạng thái)
```

Các bảng nghiệp vụ được scope theo `space_id`. `schema.sql` là schema nền cho spaces, membership, invitations, transactions/assets/debts, RLS và các hàm quyền/quản lý space. Các bảng ledger, category, finance type, report RPC và các cột bổ sung được thêm bằng migrations; chỉ chạy schema nền là chưa đủ để triển khai phiên bản frontend hiện tại.

### 6.2. Trách nhiệm các hàm SQL

- **Tạo và phân quyền space:** `add_space_owner`, `create_personal_space_for_user`, `is_space_member`, `can_manage_space_members`, `is_space_owner`.
- **Lời mời/thành viên:** `create_family_space`, `create_space_invite`, `accept_space_invite`, `revoke_space_invite`, `remove_space_member`, `set_space_member_role`, `delete_family_space`.
- **Danh mục và loại tài khoản:** seed/create/archive/rename/remove category và finance type; `set_space_finance_type_liquidity`.
- **Sổ biến động:** `capture_asset_opening_movement`, `capture_liability_opening_movement`, `append_transaction_account_movement`, `apply_account_movement`, `apply_transaction_balance_effect`, `record_account_movement`, `record_account_transfer`.
- **Đọc phân trang:** `list_space_transactions`, `list_visible_space_transactions`, `list_space_assets`, `list_space_liabilities`, `list_space_liquid_assets`, `list_space_balance_movements`, `list_account_balance_history`, `search_space_accounts`.
- **Summary:** `get_space_financial_summary`, `get_space_financial_summary_v2`, `get_space_financial_summary_comparison`, `get_visible_transaction_summary`, `format_change_text`.
- **Xóa/khôi phục:** `remove_space_account`, `replace_financial_data`; trigger hardening xóa movement của transaction/account đã xóa và giữ điều chỉnh riêng.

Các RPC security-sensitive kiểm tra `auth.uid()`/membership/role, giới hạn kích thước trang và được cấp quyền execute cho `authenticated`; RLS áp dụng thêm trên bảng. Hàm security definer cố định `search_path` để tránh phụ thuộc schema không an toàn.

### 6.3. Migration có trong repository

Đây là thứ tự theo timestamp của các file đang được Git theo dõi:

1. `20261127000000_financial_ledger_reporting.sql` — category, báo cáo, RPC giao dịch và import/replace ban đầu.
2. `20261127010000_account_movement_ledger.sql` — finance types, movement ledger, trigger cập nhật số dư, pagination và summary.
3. `20261127120000_finance_dashboard_and_labels.sql` — nhãn, thanh khoản, summary v2 và so sánh kỳ.
4. `20261127130000_account_movement_leg_cast_fix.sql` — cast rõ kiểu cho hai movement legs.
5. `20261127140000_fix_comparison_search_path.sql` — sửa lookup formatter khi `search_path` rỗng.
6. `20261127150000_add_payment_method_to_transactions.sql` — payment method.
7. `20261127160000_add_payment_and_expense_target_to_transactions.sql` — expense target và liên kết mục tiêu.
8. `20261129160000_fix_list_space_transactions_columns.sql` — sửa danh sách cột RPC transaction.
9. `20261130100000_safe_category_type_removal.sql` — xóa khi chưa dùng, archive khi còn tham chiếu.
10. `20261203000000_account_balance_history.sql` — lịch sử theo tài khoản với running balance.
11. `20261204000000_hard_delete_and_adjustment_audit.sql` — audit điều chỉnh, hard-delete movement và xóa tài khoản.
12. `20261205000000_shared_transaction_history.sql` — đọc lịch sử transaction trong mọi space người dùng là thành viên, kèm source space.
13. `20261206000000_transfer_transaction_history.sql` — ghép mỗi cặp account movement transfer thành một record lịch sử và thêm count/tổng chuyển khoản riêng.

Không chỉnh sửa migration đã áp dụng để thay đổi production; tạo migration timestamp mới và chạy theo quy trình staging/backup/parity trong README.

## 7. Chia sẻ và gửi lời mời

- RLS/membership cho phép người dùng xem các transaction thuộc các space họ là thành viên; `list_visible_space_transactions` trả `source_space_id`.
- Chuyển khoản được ghép từ hai movement cùng `transfer_id` thành một dòng; tổng chuyển khoản tách riêng, không nhập vào tổng thu/chi hay dòng tiền ròng.
- Dashboard và báo cáo vẫn gọi summary cho **space đang chọn**; cross-space history không làm gộp tổng tài chính giữa các space.
- UI có tham chiếu `list_shareable_accounts` và `set_account_share` để bật/tắt chia sẻ tài khoản cá nhân vào gia đình.
- `send-invite/index.ts` xác thực Bearer token bằng Supabase Auth, gọi RPC tạo invite rồi gửi Resend; nếu email lỗi, cố thu hồi invite. Function không dùng service-role key.

## 8. Kiểm thử

```text
tests/startup.test.js
  └── DOM harness nhẹ + mock Supabase
      ├── auth/startup timeout và retry
      ├── HTML selector contract và flow navigation
      ├── money/date form, dashboard/analysis, pagination
      └── không render dữ liệu sai hoặc quá tải 100.000 records

tests/ledger.test.js
  └── static contract cho migrations, semantics ledger, responsive UI, chart

tests/ledger.integration.test.mjs
  └── đọc function/table SQL thật từ migrations
      -> dựng schema fixture trong PGlite
      -> tạo trigger
      -> kiểm tra balance, edit/delete, transfer, borrowing/repayment,
         summary, pagination, running history và membership

tests/sharing.test.js
  └── static guard cho RLS, invite security, auth scope và Edge Function
```

`supabase/verification/ledger-parity.sql` và `rpc-diagnostics.sql` dùng với database Supabase thật; unit/integration tests không thay thế kiểm tra RLS, migration đầy đủ hoặc parity trên staging. `test_migration.mjs` là script thử nghiệm rời, có đường dẫn database tuyệt đối hard-code và không thuộc nhóm test chuẩn; không dùng làm lệnh kiểm thử triển khai.

## 9. Build, cấu hình và bảo vệ secrets

- Local: sao chép `supabase-config.example.js` thành `supabase-config.js` (đã bị Git ignore), nhập Project URL và **public anon/publishable key**.
- Production: `scripts/build.js` yêu cầu `SUPABASE_URL` và `SUPABASE_ANON_KEY`, yêu cầu URL HTTPS, từ chối giá trị placeholder, `sb_secret_` và JWT có role `service_role`.
- Build copy đúng 4 file web (`index.html`, `styles.css`, `comparison-chart.js`, `app.js`) cùng `assets/`; tạo `dist/supabase-config.js`.
- `vercel.json` cấu hình build/output và CSP/security headers. CSP cho phép scripts từ jsDelivr, fonts từ Google Fonts và kết nối Supabase.
- Không có service-role key trong browser bundle; RLS là lớp bảo vệ dữ liệu.

## 10. Các điểm lệch cần xác minh trước khi dùng tài liệu triển khai

1. **`tree.txt` đã cũ:** ghi số dòng và số migration cũ hơn file đang theo dõi. Dùng `git ls-files` làm danh sách file thực tế.
2. **README có nhắc đến file không có trong checkout này:** `20261130120000_finance_dashboard_and_labels.sql`, `20261201000000_shared_accounts.sql` và `tests/shared-accounts.integration.test.mjs`. Các file này không xuất hiện trong danh sách Git hiện tại; cần xác minh với branch/commit triển khai Supabase trước khi chạy migration theo README.
3. **Frontend gọi RPC chia sẻ tài khoản** (`list_shareable_accounts`, `set_account_share`) và có thông báo yêu cầu migration `20261201000000_shared_accounts.sql`, nhưng migration đó không có trong checkout. Vì vậy không thể xác nhận schema/RPC chia sẻ account chỉ từ mã hiện có; tính năng này có thể cần migration từ branch khác hoặc database đang chạy.
4. **Edge Function gửi email có mã triển khai, nhưng frontend hiện tại không gọi `functions.invoke('send-invite', ...)`:** Settings UI tạo link invite; không có form nhập email/gửi email trong `index.html`/`app.js` tại checkout này. Cấu hình Resend một mình chưa chứng minh luồng gửi email được kết nối từ UI.
5. `schema.sql` chỉ là nền; frontend còn phụ thuộc các migration hiện có và những RPC được liệt kê phía trên. Trước khi dựng project mới, phải đối chiếu file migration thực tế với migration history của Supabase, không chỉ làm theo danh sách phiên bản trong README.

Khi cập nhật repository, nên cập nhật đồng thời tài liệu này nếu thay đổi entry point, RPC, luồng ledger, mô hình space hoặc danh sách migration.
