# Tập bè

Trang web tập hát bè cho ca đoàn. Tải ảnh chụp hoặc PDF bản nhạc lên, trang tự nhận diện nốt,
tách từng bè (Soprano, Alto, Tenor, Bass hoặc bè chính, bè phụ) rồi phát cho bạn hát theo.
Bài đã đọc xong có thể đăng lên **thư viện chung** để mọi người cùng mở và tập.
Trang có sẵn **Tuyển tập Thánh ca Laudato Si’** (774 bài, ĐCV Thánh Giuse Sài Gòn, 2018):
gõ tên bài, một câu hát hoặc tên tác giả để tìm, bấm vào là tập.

## Cách hoạt động

- **Tìm nốt** (`public/js/omr.js`): chạy ngay trong trình duyệt. Tìm dòng kẻ nhạc, đầu nốt,
  vạch nhịp, nên biết chính xác nốt nằm ở dòng hay khe nào.
- **Đọc trường độ và bè** (`public/js/localread.js`): cũng chạy ngay trong trình duyệt, trên máy
  người dùng, không cần AI hay máy chủ nên **không tốn tiền**. Trang tìm đuôi nốt, gạch nối, cờ,
  chấm dôi, dấu lặng, dấu hoá, dấu nối, khoá nhạc, hoá biểu, nhịp, dấu lặp lại và ngoặc 1, 2,
  rồi tách bè theo hướng đuôi nốt. Ô nhịp nào cộng sai số phách thì trang đánh dấu để bạn sửa.
- **Đọc bằng AI (tuỳ chọn, mặc định tắt)** (`public/js/reader.js` → `api/read.js`): chỉ hiện nút
  "Nhờ AI đọc lại" khi máy chủ có khoá Claude API, hoặc khi mở trang bên trong Claude.
- **Tuyển tập có sẵn** (`public/js/kho.js`, `public/kho/laudato-si/`): `index.json` là danh sách
  bài (tên, tác giả, chủ đề, câu đầu, các đoạn trang của bài), `loi.json` là lời ca để tìm kiếm,
  `p/0008.webp`… là ảnh từng trang sách (300 dpi), `bai/<số bài>.json` là nốt của từng bài đã
  đọc sẵn thẳng từ PDF gốc của sách (`tools/kho-pdf/`), nên mở bài là có ngay và đúng như bản in.
  Vài bài không có tệp này thì trang đọc nốt từ ảnh ngay trên máy người dùng, như bản nhạc tải lên.
- **Thư viện** (`public/js/cloud.js`): lưu bài và ảnh trên Supabase. Mỗi trình duyệt có một
  tài khoản ẩn danh: ai cũng xem được mọi bài, nhưng chỉ máy đã đăng mới sửa hoặc xoá được bài đó.

```
public/        trang web (HTML, JS, bài mẫu)
api/read.js    (tuỳ chọn) gọi Claude để đọc lại một hệ khuông
api/config.js  cho trang biết địa chỉ Supabase và AI có bật hay không
lib/env.js     đọc biến môi trường
supabase/setup.sql  tạo bảng, kho ảnh, quyền truy cập, giới hạn lượt AI
```

## Đưa lên mạng

### 1. Supabase (lưu bài)

1. Tạo project mới ở [supabase.com](https://supabase.com).
2. Mở **SQL Editor**, dán toàn bộ `supabase/setup.sql`, bấm **Run**.
3. Vào **Authentication → Sign In / Providers**, bật **Allow anonymous sign-ins**.
4. Vào **Project Settings → API Keys**, chép **Project URL** và **publishable key** (hoặc anon key).

### 2. Vercel

1. **Add New → Project**, chọn repo này trên GitHub.
2. Framework Preset: **Other**. Không cần lệnh build.
3. Thêm **Environment Variables**:

   | Tên | Giá trị |
   |---|---|
   | `SUPABASE_URL` | Project URL của Supabase |
   | `SUPABASE_PUBLISHABLE_KEY` | publishable key (hoặc đặt tên `SUPABASE_ANON_KEY` cho anon key) |

4. Bấm **Deploy**. Từ đó mỗi lần đẩy code lên GitHub, Vercel tự cập nhật trang.

## Chi phí

- Đọc bản nhạc chạy trên máy người dùng: không tốn tiền, không cần khoá AI.
- Vercel (gói Hobby) và Supabase (gói Free) đủ cho một ca đoàn dùng.

### Bật AI đọc lại (không bắt buộc, có tính phí)

Nếu muốn có thêm nút "Nhờ AI đọc lại" cho những hệ khuông khó, thêm biến môi trường trên Vercel:
`ANTHROPIC_API_KEY` (khoá Claude API, tính phí vào tài khoản Anthropic), hoặc `TAPBE_AI_GATEWAY=1`
(gọi qua Vercel AI Gateway, tính vào tín dụng AI Gateway của nhóm Vercel). Không đặt biến nào thì
trang không bao giờ gọi AI. Tuỳ chọn thêm: `TAPBE_AI_MODEL`, `TAPBE_AI_EFFORT`. Giới hạn lượt gọi
mỗi ngày nằm trong hàm `take_ai_call()` của `supabase/setup.sql`.

## Chạy thử trên máy

```bash
npm install
```

```bash
npx vercel dev
```

Cần một tệp `.env` có các biến ở trên (không đưa tệp này lên GitHub). Trang cũng chạy được không cần
máy chủ: mở `public/` bằng một máy chủ tĩnh bất kỳ, chỉ thiếu thư viện chung.
