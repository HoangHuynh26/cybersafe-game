# Ma trận chức năng — CyberSafe Chibi

| Yêu cầu | Triển khai |
|---|---|
| Đăng ký/đăng nhập | Email, mật khẩu Argon2, JWT |
| Điều hướng người chơi | Trang chủ, Chiến dịch, Bảng xếp hạng, Tiến bộ |
| Trang chủ | Hiển thị cho khách, nút Đăng nhập ở góc phải thanh điều hướng |
| Điều hướng admin | Cấp thường có Bộ đề của tôi. Cấp cao có Bộ đề chiến dịch và Duyệt bộ đề. Cả hai cấp xem được phản hồi. |
| Phân quyền tài khoản | Cùng bảng `cs_users` với `player`, `admin` và `super_admin`. Chỉ cấp cao quản lý quyền admin thường. |
| Kho câu hỏi có sẵn | 5 chiến dịch, 50 câu, 4 đáp án/câu |
| Kịch bản phân nhánh | Mỗi bộ đề trong Chiến dịch rẽ sang thử thách hoặc bước củng cố tùy lựa chọn. |
| Điểm Chiến dịch | Máy chủ kiểm tra đường đi và tính điểm dựa vào những câu đã gặp. |
| Tiến bộ | Lịch sử, điểm tốt nhất theo chiến dịch và ôn câu sai theo từng lượt. |
| Bảng xếp hạng | Cộng điểm tốt nhất của mỗi người trong từng chiến dịch. |
| Nhân vật Chibi | Hướng dẫn, biểu cảm đúng/sai và cuộn trục kết quả |
| Đánh giá bộ đề | Sau khi hoàn thành, người chơi có thể gửi một đánh giá độ khó và góp ý tùy chọn. |
| Phản hồi bộ đề | Hai cấp quản trị xem phản hồi và lọc theo mức độ khó |
| Soạn câu hỏi | Cấp thường soạn bản nháp theo chiến dịch, với ngữ cảnh, 4 đáp án, đáp án đúng và giải thích. |
| Gửi bộ đề | Cấp thường gửi bản nháp có ít nhất 3 câu và theo dõi trạng thái. Đề được trả về có thể sửa rồi gửi lại. |
| Duyệt bộ đề | Cấp cao xem nội dung và duyệt mở đề trong Chiến dịch, hoặc trả đề kèm lý do. |
| Bộ đề chính thức | Cấp cao quản lý, chỉnh sửa và quyết định mở hoặc ẩn bộ đề. |
| Cấu hình AI | Đã loại bỏ hoàn toàn; không cần API key hoặc biến AI |
| Tài khoản | Không có UI/API khóa hoặc vô hiệu hóa người chơi |
| Database | Neon PostgreSQL lưu lượt Chiến dịch và đánh giá, kể cả với đường đi phân nhánh. |
| Web/API | Cùng origin, mặc định cổng 8666 |
| Responsive | Canh desktop 1280×720, tablet và mobile |
| Client Pygame | Có bản độc lập dùng Pygame Community Edition và gói WebAssembly của pygbag. |
