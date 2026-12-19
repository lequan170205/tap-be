# Đọc nốt từ PDF của tuyển tập

Sách Laudato Si’ được dàn trang từ Finale, nên trong PDF mỗi nốt là một ký tự của phông Opus
và mỗi dòng kẻ, đuôi nốt, gạch nối là một nét vẽ. Các tệp ở đây đọc thẳng những thứ đó
(không đoán từ ảnh), rồi ghi cho mỗi bài một tệp `public/kho/laudato-si/bai/<số bài>.json`
theo đúng dạng trang web dùng (`omr` + `read` cho từng đoạn trang). Khi mở bài, trang web dùng
tệp này; bài nào không có tệp thì trang đọc từ ảnh như trước.

- `prims.py`: lấy ký tự và nét vẽ của một trang PDF.
- `staves.py`: tìm khuông nhạc (5 dòng kẻ cách đều).
- `vread.py`: đầu nốt, đuôi, gạch nối, cờ, chấm dôi, dấu lặng, dấu hoá, khoá, hoá biểu, nhịp,
  vạch nhịp, dấu nhắc lại, liên ba, dấu nối. Hoá biểu chỉ nhận khi các dấu nằm đúng chỗ của hoá biểu
  (ngay sau khoá, đúng thứ tự Fa Đô Sol… hoặc Si Mi La…); dấu hoá đứng ngay trước nốt đầu tiên thì
  được so với các khuông khác cùng dòng để biết là của nốt hay của hoá biểu. Hoá biểu đổi giữa dòng
  (sau vạch kép, hoặc in ngay trước vạch nhịp) cũng được đọc.
- `vsys.py`: chia ô nhịp, tách bè trên/dưới của mỗi khuông, sửa vài lỗi in phổ biến.
- `export.py`: ghi tệp cho từng bài và in số ô nhịp còn lệch.

```
pip install pymupdf
KHO_PDF=/đường/dẫn/TuyenTapThanhCa_LAUDATO_SI.pdf python3 tools/kho-pdf/export.py
```
