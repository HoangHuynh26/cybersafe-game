# Báo cáo kiểm tra — CyberSafe Chibi 4.2

Ngày cập nhật: 28-11-2026

## Kiểm tra tĩnh

- Python compile (`python -m compileall -q app tests`).
- Windows launcher script ưu tiên Python 3.12 khi phiên bản được đăng ký (`py -3.12`).
- JavaScript syntax (`node --check app/static/app.js`).
- Kiểm tra dữ liệu seed: 5 chiến dịch, 10 câu mỗi chiến dịch, tổng 50 câu; mỗi câu có 4 đáp án khác nhau, một chỉ số đáp án đúng hợp lệ và lời giải thích.
- Kiểm tra mã nguồn không còn endpoint, import, schema, nút giao diện hoặc cấu hình AI.
- Kiểm tra luồng phân quyền: admin không gửi đề vào inbox; admin chỉ quản lý bản nháp của chính mình trong Bộ đề; inbox lọc đề do người chơi gửi; admin publish tạo quiz công khai.

## Kiểm thử tích hợp cần thực hiện với Neon

- Khởi động với `DATABASE_URL` của Neon và kiểm tra `GET /api/health`.
- Kiểm tra đăng ký, đăng nhập, lưu bản nháp, gửi Hộp thư admin và xuất bản bộ đề trên Neon.

## Kiểm tra bản mô phỏng ngày 03-12-2026

- Kiểm thử đủ 41 đường đi của năm kịch bản và kiểm tra lựa chọn không hợp lệ.
- Chạy gói WebAssembly do pygbag tạo trong Chromium ở kích thước máy tính và điện thoại.
- Kiểm tra trên PostgreSQL thử nghiệm từ đăng nhập, chơi Pygame trong trình duyệt, lưu lượt chơi, xem điểm CIA đến đánh dấu đã ôn và xếp hạng.
- Áp dụng nâng cấp bảng mô phỏng trên Neon hiện có. Các lượt chơi dùng để kiểm thử chức năng được lưu trong cơ sở dữ liệu thử nghiệm.

## Kiểm tra cây kịch bản trong Chiến dịch

- Kiểm tra lựa chọn an toàn và rủi ro ở cùng một câu dẫn đến hai câu có sẵn khác nhau.
- Kiểm tra lưu lượt hoàn thành và từ chối đường đi thiếu, sai thứ tự hoặc bỏ qua câu ngoài nhánh.
- Kiểm tra báo cáo kết quả, đánh giá bộ đề, Tiến bộ và Bảng xếp hạng trong Chromium ở kích thước máy tính và điện thoại.

Không đưa thông tin bí mật hoặc `.env` thật vào ZIP.

## Kiểm tra quy trình duyệt đề của quản trị viên

- Kiểm tra trên PostgreSQL cô lập việc gửi duyệt, khóa bản nháp chờ duyệt, trả về để sửa và gửi lại. Chỉ cấp cao có quyền mở đề và hai lần duyệt đồng thời chỉ xuất bản một bộ đề.
- Kiểm tra trên Chromium ở kích thước máy tính và điện thoại. Cấp thường gửi đề, cấp cao xem nội dung và mở đề. Đề đã mở xuất hiện trong Chiến dịch.
