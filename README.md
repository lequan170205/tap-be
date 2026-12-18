# Tập bè

Trang web tập hát bè cho ca đoàn. Tải ảnh chụp hoặc PDF bản nhạc lên, trang tự nhận diện nốt,
tách từng bè (Soprano, Alto, Tenor, Bass hoặc bè chính, bè phụ) rồi phát cho bạn hát theo.
Bài đã đọc xong có thể đăng lên **thư viện chung** để mọi người cùng mở và tập.

## Cách hoạt động

- **Tìm nốt** (`public/js/omr.js`): chạy ngay trong trình duyệt. Tìm dòng kẻ nhạc, đầu nốt,
  vạch nhịp, nên biết chính xác nốt nằm ở dòng hay khe nào.
- **Đọc trường độ và bè** (`public/js/reader.js` → `api/read.js`): gửi ảnh từng hệ khuông cho
  Claude. Trang tự cộng số phách từng ô nhịp, ô nào lệch thì bắt AI đọc lại (tối đa 2 lần).
- **Thư viện** (`public/js/cloud.js`): lưu bài và ảnh trên Supabase. Mỗi trình duyệt có một
  tài khoản ẩn danh: ai cũng xem được mọi bài, nhưng chỉ máy đã đăng mới sửa hoặc xoá được bài đó.

```
public/        trang web (HTML, JS, bài mẫu)
api/read.js    gọi Claude để đọc một hệ khuông (khoá Claude API, hoặc Vercel AI Gateway)
api/config.js  cho trang biết địa chỉ Supabase
lib/env.js     đọc biến môi trường
supabase/setup.sql  tạo bảng, kho ảnh, quyền truy cập, giới hạn lượt AI
```

## Đưa lên mạng

### 1. Supabase (lưu bài)

1. Tạo project mới ở [supabase.com](https://supabase.com).
2. Mở **SQL Editor**, dán toàn bộ `supabase/setup.sql`, bấm **Run**.
3. Vào **Authentication → Sign In / Providers**, bật **Allow anonymous sign-ins**.
4. Vào **Project Settings → API Keys**, chép **Project URL** và **publishable key** (hoặc anon key).

### 2. Claude (đọc bản nhạc)

Có hai cách, chọn một:

- **Không cần khoá (mặc định trên Vercel):** trang gọi Claude qua **Vercel AI Gateway**,
  tự đăng nhập bằng token OIDC của dự án. Tiền tính vào tín dụng AI Gateway của nhóm Vercel
  (xem ở **AI Gateway** trong dashboard Vercel). Hết tín dụng thì trang báo và tạm ngừng đọc.
- **Khoá Claude API riêng:** tạo khoá ở [console.anthropic.com](https://console.anthropic.com)
  → **API Keys**, rồi thêm biến `ANTHROPIC_API_KEY` ở bước 3. Có biến này thì trang gọi thẳng
  Claude API và tính phí vào tài khoản Anthropic, không qua AI Gateway nữa.

### 3. Vercel

1. **Add New → Project**, chọn repo này trên GitHub.
2. Framework Preset: **Other**. Không cần lệnh build.
3. Thêm **Environment Variables**:

   | Tên | Giá trị |
   |---|---|
   | `SUPABASE_URL` | Project URL của Supabase |
   | `SUPABASE_PUBLISHABLE_KEY` | publishable key (hoặc đặt tên `SUPABASE_ANON_KEY` cho anon key) |
   | `ANTHROPIC_API_KEY` | khoá Claude API (bỏ trống để dùng Vercel AI Gateway) |

4. Bấm **Deploy**. Từ đó mỗi lần đẩy code lên GitHub, Vercel tự cập nhật trang.

Tuỳ chọn: `TAPBE_AI_MODEL` (mặc định `claude-opus-5-5`, qua AI Gateway là `anthropic/claude-opus-5.5`),
`TAPBE_AI_EFFORT` (mặc định `high`; đặt `medium` để rẻ hơn, có thể kém chính xác hơn)
và `TAPBE_AI_GATEWAY=0` để tắt AI Gateway.

## Chi phí và giới hạn

- Mỗi hệ khuông (một hàng nhạc) cần 1 đến 3 lần gọi AI. Một trang nhạc thường có 4 đến 6 hệ khuông.
- Hãy xem số tiền thật sau vài bài đầu (trang **AI Gateway** của Vercel, hoặc **Usage** của Claude Console
  nếu dùng khoá riêng), rồi chỉnh giới hạn.
- Giới hạn nằm trong hàm `take_ai_call()` của `supabase/setup.sql`:
  `per_person` (mỗi trình duyệt mỗi ngày, mặc định 60 lần) và `per_day` (cả trang mỗi ngày, mặc định 400 lần).
  Sửa số rồi chạy lại đoạn `create or replace function public.take_ai_call()` trong SQL Editor.
- Xem và mở bài trong thư viện không tốn lượt AI.

## Chạy thử trên máy

```bash
npm install
```

```bash
npx vercel dev
```

Cần một tệp `.env` có các biến ở trên (không đưa tệp này lên GitHub). Muốn dùng AI Gateway khi chạy
trên máy thì chạy `npx vercel env pull` để lấy `VERCEL_OIDC_TOKEN`.
