# cybersafe-game

**CyberSafe Chibi** là ứng dụng web trò chơi huấn luyện nhận thức an toàn thông tin (Cybersecurity Training Game), xây dựng bằng **FastAPI**, **SQLAlchemy**, **Neon PostgreSQL** và giao diện SPA (HTML/CSS/JavaScript thuần). Web và API chạy trên cùng một máy chủ.

---

## 1. Tính năng nổi bật

- **Cây kịch bản phân nhánh (Branching Scenario Tree)**:
  - 5 chiến dịch thực tế (*Nhận diện lừa đảo*, *Tài khoản & xác thực*, *Thiết bị & kết nối*, *Dữ liệu & quyền riêng tư*, *Làm việc an toàn*), hỗ trợ nhiều bộ đề trong mỗi chiến dịch kèm phân trang 3 bộ đề/trang.
  - Chọn hành động an toàn sẽ đi theo **nhánh tiến cấp (`advance`)**; chọn hành động rủi ro sẽ rẽ vào **nhánh củng cố (`reinforce`)** kèm sơ đồ cây kịch bản trực quan ngay trong màn chơi và báo cáo sau thi.
  - Có tùy chọn chuyển đổi giữa chế độ **Kịch bản phân nhánh** (mặc định) và **Tuần tự đủ câu**.
- **Chấm điểm CIA Triad & Security Hygiene độc lập**:
  - Mỗi phương án trả lời mang điểm rủi ro (`risk_points`) và mức trừ riêng trên 4 trụ cột: **Bảo mật (`Confidentiality - C`)**, **Toàn vẹn (`Integrity - I`)**, **Sẵn sàng (`Availability - A`)** và **Vệ sinh an toàn số (`Security Hygiene`)**.
  - Điểm lượt thi được tính từ 4 trụ cột `(C + I + A + Hygiene) / 4`, hiển thị trực tiếp theo từng bước làm bài, báo cáo sau thi và thống kê trung bình tại mục **Tiến bộ**.
- **Bảng điều khiển Tiến bộ & Bộ sưu tập lỗi chung**:
  - Biểu đồ phong độ, độ phủ 5 chiến dịch, lịch sử từng lượt làm bài và phân tích chi tiết câu đúng/sai.
  - **Bộ sưu tập lỗi chung** tổng hợp mọi tình huống từng mắc lỗi xuyên suốt các chiến dịch, hỗ trợ lọc theo trạng thái (`Cần ôn` / `Đã ôn`) hoặc theo chiến dịch và đánh dấu trạng thái **Đã ôn** lưu bền vững theo tài khoản.
- **Bảng xếp hạng người chơi**:
  - Xếp hạng theo **điểm trung bình tổng** hoặc theo **từng chiến dịch** (Điểm TB / Điểm cao nhất), bục vinh danh Top 3 và danh sách chi tiết từ hạng 4 đến hạng 20.
- **Đánh giá bộ đề & Quản trị hệ thống**:
  - Người chơi gửi đánh giá độ khó và góp ý 1 lần duy nhất sau khi hoàn thành bộ đề.
  - Phân quyền 3 cấp: `player` (Người chơi), `admin` (Quản trị viên thường) và `super_admin` (Quản trị viên cấp cao).
  - Hỗ trợ soạn thảo nhiều câu hỏi cùng lúc hoặc nhập hàng loạt (Text/JSON), quy trình gửi duyệt bộ đề, quản lý tài khoản Admin và xem **Phản hồi bộ đề** có phân trang linh hoạt (`20 / 30 / 40 / 50` mục/trang).
- **Bảo mật tài khoản**: Băm mật khẩu bằng **Argon2** và xác thực phiên bằng **JWT**.

---

## 2. Yêu cầu môi trường

- **Python 3.10 trở lên** (khuyến nghị Python 3.12).
- Cơ sở dữ liệu **PostgreSQL** (khuyến nghị [Neon PostgreSQL](https://neon.tech/)).
- Trình duyệt web hiện đại (Chrome, Edge, Firefox, Safari).

---

## 3. Hướng dẫn cấu hình & chạy dự án

### Bước 1: Tải mã nguồn

```bash
git clone https://github.com/HoangHuynh26/cybersafe-game.git
cd cybersafe-game
```

### Bước 2: Tạo file `.env` ở thư mục gốc dự án

Vì lý do bảo mật, repository không kèm sẵn file `.env`. Hãy tạo file `.env` tại thư mục gốc dự án với nội dung mẫu sau:

```dotenv
# Chuỗi kết nối PostgreSQL (Neon Console -> Connect -> tắt Connection pooling)
DATABASE_URL=postgresql://ROLE:PASSWORD@ep-example.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require

# Chuỗi bí mật ký JWT (nên đặt ngẫu nhiên, dài tối thiểu 32 ký tự)
JWT_SECRET_KEY=thay_bang_chuoi_bi_mat_ngau_nhien_dai_it_nhat_32_ky_tu

# Tùy chọn: tự động tạo/nâng quyền tài khoản Quản trị viên cấp cao khi khởi động
ADMIN_EMAIL=admin@example.com
ADMIN_PASSWORD=MatKhauAdminManh123!
ADMIN_DISPLAY_NAME=Quản trị viên cấp cao
```

> **Lưu ý:**
> - Mật khẩu admin tối thiểu 8 ký tự.
> - Khi khởi động lần đầu, ứng dụng sẽ **tự động tạo bảng, nâng cấp schema và nạp sẵn 5 chiến dịch mẫu (50 câu hỏi)** vào cơ sở dữ liệu.
> - Tuyệt đối không commit hoặc chia sẻ công khai file `.env`.

### Bước 3: Cài đặt thư viện và khởi chạy

#### Trên Windows (PowerShell)

```powershell
# 1. Tạo môi trường ảo Python
python -m venv .venv

# 2. Cài đặt các gói phụ thuộc
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt

# 3. Khởi chạy server FastAPI
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8666 --reload --env-file .env
```

Hoặc bạn có thể chạy nhanh bằng file `run.bat` / `run.ps1` (sau khi đã tạo `.env`).

#### Trên macOS / Linux

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8666 --reload --env-file .env
```

### Bước 4: Truy cập ứng dụng

- Giao diện chính: `http://127.0.0.1:8666`
- Kiểm tra tình trạng hệ thống: `http://127.0.0.1:8666/api/health`
- Tài liệu API tương tác (Swagger UI): `http://127.0.0.1:8666/docs`

---

## 4. Phân quyền tài khoản

| Vai trò | Giá trị `role` | Quyền hạn |
| --- | --- | --- |
| Người chơi | `player` | Tham gia chiến dịch, xem bảng xếp hạng, theo dõi CIA/Hygiene, ôn tập bộ sưu tập lỗi và đánh giá bộ đề. |
| Quản trị viên thường | `admin` | Soạn/nhập hàng loạt câu hỏi, gửi duyệt bộ đề và xem phản hồi từ người chơi. |
| Quản trị viên cấp cao | `super_admin` | Quản lý toàn bộ bộ đề chiến dịch, duyệt/trả về bản nháp, quản lý tài khoản quản trị viên và xem phản hồi. |

---

## 5. Kiểm thử nhanh

```powershell
# Kiểm tra cú pháp Python và JavaScript
.\.venv\Scripts\python.exe -m compileall -q app tests
node --check app/static/app.js
```

---

## 6. Triển khai lên Render

- **Build command**: `pip install -r requirements.txt`
- **Start command**: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- Cấu hình các biến môi trường `DATABASE_URL`, `JWT_SECRET_KEY` (và tùy chọn `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_DISPLAY_NAME`) trong phần **Environment** của Render.

---

## 7. Client Pygame độc lập (tùy chọn)

Xem chi tiết hướng dẫn chạy hoặc đóng gói bản WebAssembly (`pygbag`) tại [desktop_client/README.md](desktop_client/README.md).
