# Dòng Tiền

Ứng dụng quản lý thu chi, tài sản và khoản nợ bằng HTML/CSS/JavaScript thuần. Đăng nhập bằng email/mật khẩu hoặc Google; mọi dữ liệu tài chính đã đăng nhập được lưu trong Supabase SQL. Mỗi tài khoản có không gian cá nhân riêng và có thể tham gia không gian gia đình. Chỉ dữ liệu được tạo trong một không gian gia đình mới hiển thị với các thành viên của không gian đó.

## Chạy và kiểm tra

Yêu cầu Node.js 18 trở lên:

```powershell
npm start
npm run check
npm test
```

Mở `http://localhost:3000`. Cần cấu hình Supabase mới có thể đăng nhập; ứng dụng không hiển thị sổ tài chính khi chưa xác thực. JSON sao lưu/khôi phục vẫn có trong **Cài đặt**. Dữ liệu cũ từng lưu trên trình duyệt có thể được chuyển lên không gian cá nhân sau khi đăng nhập.

## Tạo Supabase

1. Tạo dự án Supabase. Trên dự án mới, chạy [`supabase/schema.sql`](supabase/schema.sql) một lần để tạo schema nền. Với dự án đang dùng, không tạo lại cơ sở dữ liệu; trước hết tạo bản sao lưu, ghi nhận số dòng/tổng số dư của `transactions`, `assets` và `debts`, rồi chạy migrations bổ sung theo thứ tự tên: `20261127000000`, `20261127010000`, `20261127120000`, `20261127130000`, `20261127140000`, `20261127150000`, `20261127160000`, `20261129160000`, `20261130100000`, `20261130120000`, `20261201000000`, `20261203000000`, `20261204000000`, `20261205000000`, `20261206000000`. Ưu tiên Supabase CLI để migration được ghi vào lịch sử phiên bản: `supabase link --project-ref <project-ref>`, kiểm tra `supabase migration list`, rồi chạy `supabase db push`. Nếu phải chạy SQL Editor, chạy từng file theo đúng thứ tự; chỉ sau khi file hoàn tất và các kiểm tra hậu migration đạt yêu cầu mới đăng ký các phiên bản đã chạy bằng `supabase migration repair --status applied <timestamp...>`. Không đánh dấu file lỗi hoặc chạy dở là đã áp dụng. Các migration bổ sung, không xóa hoặc đổi ID/nhãn giao dịch cũ. Trước production, chạy trên staging có bản sao dữ liệu và kiểm tra [`supabase/verification/ledger-parity.sql`](supabase/verification/ledger-parity.sql); hai kết quả phải rỗng. So sánh số dòng, tổng thu/chi và số dư trước/sau, giữ bản sao lưu đã kiểm tra để phục hồi nếu xác thực thất bại.

Migration `20261127140000` sửa RPC so sánh tháng gọi formatter trong khi `search_path` bị khóa rỗng. Nếu dashboard báo SQLSTATE `42883` tại RPC `get_space_financial_summary_comparison`, áp dụng file migration mới này trên staging đã áp dụng các migration trước đó, kiểm tra lại rồi triển khai production. Đây là sửa lỗi SQL, không phải lệnh làm mới cache; không cần xóa dữ liệu tài chính.

Migration `20261127000000` chạy trong transaction và thay đúng function `list_space_transactions(uuid, timestamptz, text, integer, text)` trước khi đổi kiểu trả về; nếu file thất bại, transaction rollback. Lấy lại toàn bộ file mới nhất từ nhánh `main` và chạy lại nguyên file này, không chỉ chạy đoạn `CREATE FUNCTION` hoặc tự `DROP` function. Nếu database báo function có dependency bên ngoài, dừng lại để kiểm tra dependency thay vì dùng `CASCADE`.
2. Trong **Project Settings → API**, dùng Project URL và **anon/public (publishable) key**. Không đưa service-role/secret key vào website, Vercel environment variables hoặc bất kỳ tệp nào được phân phối cho trình duyệt.
3. Với chạy local, sao chép `supabase-config.example.js` thành `supabase-config.js`, điền URL và public key, sau đó chạy `npm start`. Tệp local này được Git bỏ qua. Tài khoản mới có thể cần xác nhận email theo thiết lập Auth của dự án.
4. Trong **Authentication → URL Configuration**, đặt **Site URL** là URL production. Thêm chính xác các URL callback được dùng vào **Redirect URLs**, ví dụ `http://localhost:3000/**`, `https://your-domain.example/**` và các domain Preview của Vercel mà bạn cho phép. Không dùng wildcard rộng hơn phạm vi domain của dự án.
5. Để đưa dữ liệu cũ từ browser localStorage lên tài khoản, đăng nhập bằng cùng trình duyệt, mở **Cài đặt → Chuyển dữ liệu trên thiết bị** và xác nhận thay thế dữ liệu trong không gian cá nhân. Dữ liệu cũ không tự động tải lên hoặc được chia sẻ.

## Đăng nhập Google (cần chủ dự án cấu hình)

1. Trong Google Cloud Console, tạo OAuth Client ID kiểu **Web application**. Thêm domain production, `http://localhost:3000` và từng origin Preview được phép vào **Authorized JavaScript origins**.
2. Trong Supabase **Authentication → Providers → Google**, bật Google và nhập OAuth Client ID/Client Secret. Supabase hiển thị callback URI theo dạng `https://<project-ref>.supabase.co/auth/v1/callback`; thêm URI chính xác đó vào **Authorized redirect URIs** trong Google Cloud.
3. Lưu cấu hình Google, rồi kiểm tra Site URL/Redirect URLs ở Supabase. Client secret chỉ được nhập vào Supabase, không commit vào repository. Người dùng sẽ được yêu cầu xác nhận email trước khi chấp nhận lời mời gia đình.

## Email mời và liên kết gia đình an toàn

RLS giới hạn mọi truy vấn theo membership của không gian. Link mời chứa token ngẫu nhiên 256-bit; cơ sở dữ liệu chỉ lưu SHA-256 digest, link dùng một lần, hết hạn sau 7 ngày, có thể thu hồi, và lời mời email chỉ được chấp nhận bởi tài khoản có email đã xác minh trùng với người nhận. Giới hạn tối đa 50 lời mời đang hiệu lực cho mỗi không gian. Chỉ owner/admin có thể quản lý lời mời/thành viên; chỉ owner có thể xóa không gian hoặc thay đổi quyền admin. Thành viên có thể xem, thêm, sửa và xóa dữ liệu trong không gian gia đình. Sao lưu/khôi phục/xóa toàn bộ chỉ hoạt động trong không gian cá nhân.

Gửi email thực hiện qua Supabase Edge Function `send-invite` và Resend; không có service-role key trong client hoặc Edge Function. Chủ dự án cần:

1. Cài Supabase CLI, đăng nhập và liên kết thư mục này với project (`supabase login`, `supabase link --project-ref your-project-ref`).
2. Xác minh domain gửi thư trong Resend và chọn địa chỉ `from` trên domain đó.
3. Đặt các secrets cho Edge Function rồi deploy:

   ```powershell
   supabase secrets set RESEND_API_KEY="re_replace-with-your-key" INVITE_FROM_EMAIL="finance@your-domain.example" PUBLIC_APP_URL="https://your-domain.example"
   supabase functions deploy send-invite
   ```

`SUPABASE_URL` và `SUPABASE_ANON_KEY` do môi trường Supabase Edge Functions cung cấp. `PUBLIC_APP_URL` phải là origin triển khai ứng dụng được tin cậy; cập nhật lại khi đổi domain. Nếu Resend gửi thất bại, lời mời được thu hồi tự động. Tạo liên kết chia sẻ không cần gửi email; link chỉ được phát hành sau khi RLS/RPC xác nhận người tạo là owner/admin.

## Chia sẻ tài khoản cá nhân với gia đình

Migration `20261201000000_shared_accounts.sql` thêm bảng `account_shares`. Trong **Cài đặt → không gian gia đình**, mỗi thành viên tích chọn tài sản/khoản phải trả **trong không gian cá nhân của mình** để chia sẻ vào gia đình:

- Tài khoản chỉ có **một số dư duy nhất**. Giao dịch ghi ở không gian nào cũng cập nhật số dư đó, nên cả không gian cá nhân và gia đình đều thấy cùng một số dư và toàn bộ biến động. Biến động từ không gian khác hiển thị "· từ {tên không gian}".
- Lịch sử giao dịch hiển thị giao dịch từ các không gian mà người dùng là thành viên, kèm tên không gian nguồn; giao dịch thuộc không gian khác chỉ xem được, không sửa/xóa từ màn hình hiện tại.
- Thu nhập/chi tiêu vẫn tính cho không gian đã ghi giao dịch. Tổng tài sản/nợ của gia đình gồm tài khoản riêng của gia đình cộng tài khoản được chia sẻ vào.
- Ở gia đình, tài khoản được chia sẻ hiện "Chia sẻ bởi {email}" và không có nút Sửa/Xóa. Chỉ chủ tài khoản sửa/xóa được; chủ tài khoản hoặc owner/admin gia đình bỏ chia sẻ được.
- Bỏ chia sẻ: gia đình không liên kết giao dịch mới vào tài khoản đó; giao dịch cũ vẫn xóa được (số dư được hoàn lại).
- Gỡ thành viên sẽ gỡ các tài khoản họ đã chia sẻ. Xóa không gian gia đình **không** hoàn lại giao dịch đã ghi trên tài khoản cá nhân; biến động được chuyển về không gian cá nhân kèm tên gia đình làm nguồn.

Kiểm thử đầy đủ (schema + mọi migration + RLS, 2 người dùng) nằm ở `tests/shared-accounts.integration.test.mjs`, chạy bằng `npm test`.

### Bật gửi lời mời qua Resend (lần đầu)

1. Tạo tài khoản Resend, vào **Domains** thêm domain của bạn và thêm các bản ghi DNS được yêu cầu cho đến khi trạng thái là Verified. Khi chưa có domain, Resend chỉ cho gửi từ `onboarding@resend.dev` tới chính email đăng ký Resend, nên chỉ dùng được để thử.
2. Vào **API Keys** tạo key quyền *Sending access*. Key này chỉ đặt trong Supabase secrets, không đặt trong Vercel hoặc mã nguồn.
3. Trên máy tính: `supabase login`, `supabase link --project-ref <project-ref>`, rồi chạy lệnh `secrets set` và `functions deploy send-invite` ở mục trên, với `PUBLIC_APP_URL="https://mfm-pi.vercel.app"` (hoặc domain chính thức).
4. Supabase Dashboard → **Authentication → URL Configuration**: Site URL là domain Vercel; thêm `https://mfm-pi.vercel.app/**` vào Redirect URLs.
5. Mở app → tạo không gian gia đình → nhập email người nhà → **Gửi lời mời**. Người nhận đăng nhập bằng đúng email đó (đã xác minh) rồi mở link trong thư. Nếu chưa deploy Edge Function, dùng **Tạo liên kết mời an toàn** và gửi link qua Zalo/Messenger.

## Triển khai Vercel

1. Import repository vào Vercel. Chọn **Framework Preset: Other**, Build Command `npm run build`, Output Directory `dist`.
2. Trong **Project Settings → Environment Variables**, thêm `SUPABASE_URL` và `SUPABASE_ANON_KEY`, dùng public anon/publishable key cho Production và các Preview cần thiết. Những giá trị này được nhúng vào client bundle; không bao giờ đặt service-role key ở đây. Build từ chối các giá trị có dạng secret/service-role.
3. Cấu hình Supabase Auth URL và Google OAuth như trên cho từng domain dùng được; đặt `PUBLIC_APP_URL` của Edge Function trùng domain chính thức muốn tạo link mời.
4. Triển khai `send-invite` riêng bằng Supabase CLI như phần trên. Sau đó build/redeploy Vercel khi thay đổi biến môi trường hoặc domain.

RLS là ranh giới bảo vệ dữ liệu; không dựa vào bộ lọc UI. Mọi record phải thuộc một `space_id` và chỉ thành viên của đúng space mới đọc/ghi được. Chạy `npm test` để kiểm tra các guard quan trọng ở client/schema/Edge Function; kiểm tra đăng nhập, Google OAuth, RLS và gửi email thật cần project Supabase/Google/Resend đã cấu hình bởi chủ dự án.

## Sổ giao dịch, số dư và báo cáo

Giao dịch, tài sản, khoản phải trả và biến động số dư được tải theo trang keyset có giới hạn; tìm tài khoản liên kết cũng chỉ trả tối đa 25 kết quả. Lịch sử giao dịch có thể hiển thị giao dịch thu/chi từ mọi không gian người dùng là thành viên, kèm tên không gian nguồn; giao dịch thuộc không gian khác chỉ xem được, không sửa/xóa từ màn hình hiện tại. Chuyển khoản giữa hai tài khoản cũng xuất hiện thành một dòng riêng trong lịch sử, có tên tài khoản nguồn/đích và không bị tính vào thu nhập, chi tiêu hay dòng tiền ròng. Số liệu dashboard và báo cáo vẫn được tính riêng theo không gian đang chọn. Bộ đếm và tổng thu/chi/chuyển khoản trong danh sách lịch sử được tính trên toàn bộ các không gian thành viên; số dư, tỷ lệ chi/thu, tỷ lệ tiết kiệm, trả nợ/vay/mua tài sản trong tháng và tổng hợp theo loại được tính trong PostgreSQL qua RPC có kiểm tra membership, không tính từ các trang đang hiển thị. Dữ liệu tài chính vẫn được bảo vệ bởi RLS.

Để hiển thị chuyển khoản đã ghi trong lịch sử, áp dụng migration `20261206000000_transfer_transaction_history.sql` sau các migration trước đó. Lịch sử ghép hai biến động cùng `transfer_id` thành đúng một dòng và chỉ bao gồm cặp chuyển khoản đầy đủ.

Dashboard và báo cáo gộp các loại tài sản, nợ và danh mục có nhãn trùng nhau (không phân biệt hoa thường hoặc khoảng trắng đầu/cuối), đồng thời cộng số tiền để tránh lặp dòng mà không làm thay đổi tổng số liệu.

Sổ biến động ghi số dư mở đầu, giao dịch, chuyển khoản, mua tài sản, vay và trả nợ; RLS chỉ cho thành viên của đúng không gian đọc. Điều chỉnh số dư thủ công chỉ được lưu trong bảng nhật ký riêng, không xuất hiện thành một giao dịch trong sổ biến động. Mọi biến động giao dịch được ghi từ một form duy nhất (nút ＋ ở trang Giao dịch) gồm ba tab:

Trong **Tài sản & nợ**, nút **Lịch sử** trên từng tài khoản mở danh sách biến động theo thời điểm phát sinh, gồm số tiền tăng/giảm và số dư lũy kế sau từng biến động. Danh sách tải theo trang và tính số dư từ toàn bộ sổ của tài khoản; trường tiền trong form tự chèn dấu phân cách hàng nghìn theo định dạng Việt Nam khi nhập. Số tiền VND chỉ nhận số nguyên; phần thập phân được giữ nguyên lúc nhập và báo lỗi khi lưu thay vì bị đổi thành số khác.

| Tab | Tài khoản tiền | Mục đích | Số dư tự cập nhật |
| --- | --- | --- | --- |
| Chi tiêu | Tài sản (giảm) hoặc thẻ/khoản nợ (dư nợ tăng) | Thông thường / Mua, nạp thêm tài sản (tài sản tăng) / Trả nợ (dư nợ giảm) | Ví dụ chi mua cổ phiếu ACB từ ví: ví −, ACB + |
| Thu nhập | Tài sản (tăng) hoặc thẻ/khoản nợ (dư nợ giảm) | Thông thường / Bán, rút từ tài sản (tài sản giảm) / Vay (dư nợ tăng) | Ví dụ bán ACB về ví: ví +, ACB − |
| Chuyển khoản | Tài sản chuyển đi | Tài sản nhận | Không tính vào thu nhập/chi tiêu |

Bỏ trống tài khoản tiền giữ giao dịch không liên kết và không làm thay đổi số dư. Form hiển thị trước số dư nào sẽ thay đổi và chặn thao tác làm số dư âm. Chuyển khoản là biến động không sửa được sau khi ghi. Tài sản/khoản nợ có thể tạo với số dư đầu kỳ bằng 0. Nút **Xóa** gọi RPC `remove_space_account` để xóa vĩnh viễn tài khoản và lịch sử số dư; giao dịch thu/chi vẫn được giữ để bảo toàn báo cáo nhưng bị bỏ liên kết với tài khoản đã xóa. Xóa giao dịch sẽ hoàn lại số dư liên quan rồi xóa toàn bộ các biến động của giao dịch khỏi cơ sở dữ liệu; chỉnh sửa giao dịch vẫn giữ lịch sử đảo để bảo toàn kiểm toán. Chuyển khoản/mua tài sản chuyển cùng một số tiền giữa hai tài sản; trả nợ giảm cả tài sản tiền trả và khoản phải trả; vay mới tăng cả tiền nhận và khoản phải trả. Dùng một cách ghi cho mỗi sự kiện thực tế, không ghi thêm biến động độc lập nếu giao dịch liên kết đã ghi cùng sự kiện.

Loại tài sản/khoản phải trả và trạng thái thanh khoản được cấu hình theo không gian. Danh mục và loại chưa được sử dụng có thể xóa; nếu đã được giao dịch, tài sản hoặc khoản nợ tham chiếu thì chúng được lưu trữ để giữ nguyên lịch sử. Bản sao lưu v2 bao gồm các trang đầy đủ của giao dịch, tài khoản đã lưu trữ và biến động; tệp v1 vẫn có thể được khôi phục nhưng không chứa lịch sử biến động độc lập. Khôi phục toàn bộ chỉ áp dụng cho không gian cá nhân và không xóa sổ biến động hiện có; các mục điều chỉnh từ bản sao lưu cũ không được nhập lại vào sổ biến động. Giá trị tài sản là số dư do người dùng ghi nhận, không phải định giá thị trường. Giá trị ròng là tổng tài sản trừ nợ; luồng thu/chi được báo cáo riêng.

Danh mục thu nhập/chi tiêu và loại tài sản/khoản phải trả được cấu hình theo không gian; có thể đổi tên, bật/tắt thanh khoản và xóa. Thao tác xóa kiểm tra tham chiếu trong đúng không gian trước; cấu hình đã dùng được lưu trữ thay vì xóa cứng, còn giao dịch tiếp tục giữ nhãn danh mục tại thời điểm ghi nhận. Các migration có tính bổ sung để có thể khôi phục bản website trước đó mà không gỡ schema. Không có migration down tự động vì xóa movement sẽ làm mất kiểm toán; khi cần rollback ứng dụng, triển khai lại phiên bản website trước mà vẫn giữ schema mới. Khi cần khôi phục dữ liệu, kiểm tra bản sao lưu và phục hồi trong môi trường riêng trước khi thay thế dữ liệu production. Không xóa thủ công cột/liên kết hoặc bảng biến động sau khi đã sử dụng.

`npm test` bao gồm các kiểm tra UI/cấu trúc và một PostgreSQL WASM (PGlite) harness chạy trực tiếp các function/trigger lấy từ migration với schema fixture tối thiểu. Harness kiểm tra sửa/xóa giao dịch liên kết, giao dịch không liên kết, mua/chuyển tiền, trả nợ/vay, báo cáo kỳ trống và keyset có timestamp trùng. Kiểm tra startup riêng dùng 100.000 giao dịch giả lập để đảm bảo trình duyệt nhận chỉ các trang giới hạn. Các bài test không chạy toàn bộ migration Supabase hoặc xác nhận RLS/policies, triggers/schema chưa được trích vào fixture, hay dữ liệu production. Vì vậy, trước khi phát hành database, vẫn phải dùng bản sao staging để chạy đầy đủ migrations và kiểm tra quyền RLS, backup/parity, tạo/sửa/xóa giao dịch hai vế và so sánh số dòng/tổng số dư. Ghi thời gian và kế hoạch thực thi `EXPLAIN (ANALYZE, BUFFERS)` cho RPC phân trang/tổng hợp; chỉ cân nhắc partitioning nếu đo đạc cho thấy index và keyset hiện tại không đáp ứng được.

Nếu ứng dụng báo `PGRST202`, lỗi kèm tên RPC sẽ cho biết hàm nào không được PostgREST tìm thấy. Trên đúng dự án Supabase, chạy truy vấn chỉ đọc [`supabase/verification/rpc-diagnostics.sql`](supabase/verification/rpc-diagnostics.sql). Nếu `installed` là `false`, kiểm tra migration tương ứng trong kết quả và các migration trước nó đã chạy thành công theo thứ tự `20261127000000` → `20261127010000` → `20261127120000`; chạy trên staging trước khi thay đổi production. Chỉ khi hàm/signature báo `installed = true` mà API vẫn trả `PGRST202`, có thể làm mới schema cache bằng `notify pgrst, 'reload schema';`, rồi thử lại ứng dụng. Không dùng lệnh reload để thay thế migration còn thiếu.
